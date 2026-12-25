// `off` AI-execution adapter: the default. Every call fails with ai_disabled; the manual path is unaffected. An Ask POII
// chat then answers without AI (ADR-0020 §2, §6), in both modes (ADR-0024).
import { AppError } from '../common/errors.js';
import type {
  AiAskPreview, AiAskSent, AiExecution, AiExecutionPort, AiPreview, AiStatusInfo, AiUsageInfo, AiWorkFrom, AiWorkPreview, AiWorkRoundCheck,
  AiWorkSent,
} from '../ports/ai-execution.js';

export const aiDisabled = () => new AppError(503, 'ai_disabled', 'AI execution is off; use the manual path');

export class OffAiExecution implements AiExecutionPort {
  readonly name = 'off';
  readonly enabled = false;

  status(): AiStatusInfo {
    throw aiDisabled();
  }

  async usage(): Promise<AiUsageInfo> {
    throw aiDisabled();
  }

  async preview(): Promise<AiPreview> {
    throw aiDisabled();
  }

  async getPreview(): Promise<AiPreview> {
    throw aiDisabled();
  }

  async execute(): Promise<AiExecution> {
    throw aiDisabled();
  }

  async run(): Promise<AiExecution> {
    throw aiDisabled();
  }

  async runOrganise(): Promise<AiExecution> {
    throw aiDisabled();
  }

  async previewAsk(): Promise<AiAskPreview> {
    throw aiDisabled();
  }

  async sendAsk(): Promise<AiAskSent> {
    throw aiDisabled();
  }

  async previewWork(): Promise<AiWorkPreview> {
    throw aiDisabled();
  }

  async sendWork(): Promise<AiWorkSent> {
    throw aiDisabled();
  }

  async checkWorkRound(): Promise<AiWorkRoundCheck> {
    throw aiDisabled();
  }

  async decideWorkRound(): Promise<AiWorkFrom> {
    throw aiDisabled();
  }
}
