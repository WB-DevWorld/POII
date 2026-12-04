// Every route the API's controllers declare, for tests that go through all of them one by one (a viewer's and an
// approver's refusals). Read from Nest's metadata, so a route added later is in the list without anyone adding it.
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { newId } from '../src/common/util.js';
import type { TestApi } from './helpers.js';

export interface DeclaredRoute {
  method: string;
  /** As declared, e.g. `/v1/records/:id/confirm`. */
  template: string;
  /** The template with each :param filled with a fresh id. */
  path: string;
}

/** Every route a controller declares, as [METHOD, path] with each :param filled with a fresh id. */
export function declaredRoutes(api: TestApi): DeclaredRoute[] {
  const out: DeclaredRoute[] = [];
  const names: Record<number, string> = {
    [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH',
  };
  for (const mod of api.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!type) continue;
      const bases = [Reflect.getMetadata('path', type)].flat() as string[];
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        const fn = (type.prototype as Record<string, unknown>)[name];
        if (typeof fn !== 'function' || name === 'constructor') continue;
        const paths = Reflect.getMetadata('path', fn) as string | string[] | undefined;
        const method = Reflect.getMetadata('method', fn) as number | undefined;
        if (paths === undefined || method === undefined || !names[method]) continue;
        for (const base of bases) {
          for (const p of [paths].flat()) {
            const template = `/${[base, p].map(s => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
            out.push({ method: names[method]!, template, path: template.replace(/:[A-Za-z]+/g, () => newId()) });
          }
        }
      }
    }
  }
  return out;
}
