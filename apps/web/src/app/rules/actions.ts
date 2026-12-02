'use server';

// Rules (ADR-0015 §6): create one, run it again, turn it off or on, undo it, delete it. Every write goes to the API,
// which applies the rule; nothing here decides on its own. Rules are the owner's: the API refuses anyone without
// authority (authority_required), and the refusal comes back in plain words like every other (ProblemNotice).
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { RuleRunResponse, RuleUndoResponse, RuleView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { parseExportProjectValue } from '@/lib/labelling';
import { apiJson, toProblem } from '@/lib/api';
import { idOrUndefined } from '@/lib/files';

class InputProblem extends Error {}

/**
 * Goes to `href` with the page drawn afresh. A redirect that changes only the #part of the address would otherwise
 * show the page the browser already holds (Next keeps it), without the change just made.
 */
function goTo(href: string): never {
  try {
    refresh();
  } catch {
    // Outside a server action there is nothing kept to refresh.
  }
  redirect(href);
}

const failure = (error: unknown): ActionState =>
  error instanceof InputProblem ? { ok: false, problem: { code: 'invalid_input', message: error.message } } : { ok: false, problem: toProblem(error) };

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
};

function id(fd: FormData, name: string, what: string): string {
  const value = idOrUndefined(text(fd, name));
  if (!value) throw new InputProblem(`Reload the page and choose the ${what} again.`);
  return value;
}

const ruleHref = (ruleId: string, notice: string) => `/rules?notice=${notice}#rule-${ruleId}`;

/** Creates a rule from the form's condition and action, and lets the API apply it at once. */
export async function createRuleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let created: RuleRunResponse;
  try {
    const name = text(fd, 'name');
    if (!name) throw new InputProblem('Give the rule a name, so you can tell it apart later.');
    if (name.length > 200) throw new InputProblem('Keep the name to 200 characters.');

    const condition: Record<string, unknown> = {};
    const picked = text(fd, 'exportProject');
    const provider = text(fd, 'exportProvider');
    const exportProjectId = text(fd, 'exportProjectId');
    if (picked) {
      const chosen = parseExportProjectValue(picked);
      if (!chosen) throw new InputProblem('Choose the export project again.');
      condition.exportProject = chosen;
    } else if (provider || exportProjectId) {
      if (provider !== 'chatgpt' && provider !== 'claude') throw new InputProblem('Choose whether the export project is from ChatGPT or from Claude.');
      if (!exportProjectId) throw new InputProblem('Type the export project’s id, as the import library shows it.');
      if (exportProjectId.length > 200) throw new InputProblem('Keep the export project’s id to 200 characters.');
      condition.exportProject = { provider, id: exportProjectId };
    }
    const titleContains = text(fd, 'titleContains');
    if (titleContains) {
      if (titleContains.length > 200) throw new InputProblem('Keep the words in the title to 200 characters.');
      condition.titleContains = titleContains;
    }
    const sourceKind = text(fd, 'sourceKind');
    if (sourceKind) {
      if (sourceKind !== 'paste' && sourceKind !== 'upload' && sourceKind !== 'import') throw new InputProblem('Choose how the source came in.');
      condition.sourceKind = sourceKind;
    }
    if (!Object.keys(condition).length) {
      throw new InputProblem('Say when the rule applies: words in the title, how a source came in, or an export project.');
    }

    const action: Record<string, unknown> = {};
    const target = text(fd, 'target');
    if (target) {
      const [kind, targetId] = target.split(':');
      const place = idOrUndefined(targetId);
      if (!place || (kind !== 'project' && kind !== 'folder')) throw new InputProblem('Choose the project or folder again.');
      action[kind === 'project' ? 'projectId' : 'folderId'] = place;
    }
    if (text(fd, 'labelId')) action.labelId = id(fd, 'labelId', 'label');
    if (!Object.keys(action).length) throw new InputProblem('Say what the rule does: file the source somewhere, add a label, or both.');

    created = await apiJson<RuleRunResponse>('/v1/rules', { method: 'POST', body: { name, condition, action } });
  } catch (error) {
    return failure(error);
  }
  goTo(ruleHref(created.rule.id, 'rule-created'));
}

/** Applies the rule again to every source it matches (and turns it on). What it did before stays. */
export async function runRuleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let ruleId: string;
  try {
    ruleId = id(fd, 'ruleId', 'rule');
    await apiJson<RuleRunResponse>(`/v1/rules/${ruleId}/run`, { method: 'POST', body: {} });
  } catch (error) {
    return failure(error);
  }
  goTo(ruleHref(ruleId, 'rule-run'));
}

/** Turns a rule off (it leaves new sources alone; what it did stays) or on again. */
export async function toggleRuleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let rule: RuleView;
  try {
    const ruleId = id(fd, 'ruleId', 'rule');
    const enabled = text(fd, 'enabled') === 'true';
    rule = await apiJson<RuleView>(`/v1/rules/${ruleId}`, { method: 'PATCH', body: { enabled } });
  } catch (error) {
    return failure(error);
  }
  goTo(ruleHref(rule.id, rule.enabled ? 'rule-on' : 'rule-off'));
}

/** Takes out exactly what the rule did, and turns it off. The page asked first, saying what goes and what stays. */
export async function undoRuleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let undone: RuleUndoResponse;
  try {
    const ruleId = id(fd, 'ruleId', 'rule');
    undone = await apiJson<RuleUndoResponse>(`/v1/rules/${ruleId}/undo`, { method: 'POST', body: {} });
  } catch (error) {
    return failure(error);
  }
  goTo(ruleHref(undone.rule.id, 'rule-undone'));
}

/** Undoes the rule, then deletes it. The page asked first. */
export async function removeRuleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const ruleId = id(fd, 'ruleId', 'rule');
    await apiJson(`/v1/rules/${ruleId}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error);
  }
  goTo('/rules?notice=rule-removed');
}
