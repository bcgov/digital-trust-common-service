import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import type Handlebars from 'handlebars';

import {
  validateVerificationVariables,
  type VerificationVariables,
  type VerificationVariablesSchema,
} from './verification-parameters';
import { checkPublishedVerificationTemplates } from './verification-template.checker';
import {
  createVerificationHandlebars,
  createVerificationTimeContext,
  predicateInt32,
  VERIFICATION_TEMPLATE_OPTIONS,
  VerificationTemplateError,
  type VerificationTimeContext,
} from './verification-template.helpers';

export const VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES = 128;

interface PredicateValue {
  value: string | number;
}

export interface VerificationTemplateProfile<T extends PredicateValue> {
  tenantId: string;
  id: string;
  version: string;
  status: 'draft' | 'published' | 'deprecated';
  query: unknown;
  predicates?: readonly T[];
  variablesSchema: VerificationVariablesSchema;
}

type RenderedPredicate<T extends PredicateValue> = Omit<T, 'value'> & {
  value: number;
};

export interface RenderedVerificationTemplates<T extends PredicateValue> {
  variables: VerificationVariables;
  time: VerificationTimeContext;
  predicates: RenderedPredicate<T>[];
}

interface CompiledTemplate {
  source: string;
  render: Handlebars.TemplateDelegate<VerificationVariables>;
}

export class VerificationTemplateRenderer {
  private readonly engine = createVerificationHandlebars();
  private readonly cache = new Map<string, Map<number, CompiledTemplate>>();

  public render<T extends PredicateValue>(
    profile: VerificationTemplateProfile<T>,
    input?: unknown,
    instant: Date = new Date(),
  ): RenderedVerificationTemplates<T> {
    if (profile.status !== 'published') {
      throw new ConflictException('Only published profiles can be rendered');
    }

    const key = JSON.stringify([profile.tenantId, profile.id, profile.version]);
    let variables: VerificationVariables;
    try {
      variables = validateVerificationVariables(profile.variablesSchema, input);
    } catch (error) {
      if (error instanceof BadRequestException && !this.cache.has(key)) {
        this.checkPublishedProfile(profile);
      }
      throw error;
    }
    const time = createVerificationTimeContext(instant);
    const templates = this.compiledTemplates(profile, key);
    const predicates: RenderedPredicate<T>[] = [];
    const issues: { path: (string | number)[]; message: string }[] = [];

    for (const [index, predicate] of (profile.predicates ?? []).entries()) {
      try {
        let value: number;
        if (typeof predicate.value === 'number') {
          value = predicateInt32(predicate.value);
        } else {
          const template = templates.get(index);
          if (template === undefined || template.source !== predicate.value) {
            throw new InternalServerErrorException(
              'Published verification profile is invalid',
            );
          }
          value = predicateInt32(template.render(variables, { data: time }));
        }
        predicates.push({ ...structuredClone(predicate), value });
      } catch (error) {
        if (!(error instanceof VerificationTemplateError)) throw error;
        issues.push({
          path: ['predicates', index, 'value'],
          message: error.message,
        });
      }
    }

    if (issues.length > 0) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message: 'Verification predicates failed rendering',
        details: issues,
      });
    }
    return { variables, time, predicates };
  }

  private compiledTemplates<T extends PredicateValue>(
    profile: VerificationTemplateProfile<T>,
    key: string,
  ): Map<number, CompiledTemplate> {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      for (const [index, template] of cached) {
        if (profile.predicates?.[index]?.value !== template.source) {
          throw new InternalServerErrorException(
            'Published verification profile is invalid',
          );
        }
      }
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    const checked = this.checkPublishedProfile(profile);
    const templates = new Map<number, CompiledTemplate>();
    for (const template of checked.templates) {
      const render: Handlebars.TemplateDelegate<VerificationVariables> =
        template.literalValue === undefined
          ? this.engine.compile<VerificationVariables>(template.source, {
              ...VERIFICATION_TEMPLATE_OPTIONS,
            })
          : () => String(template.literalValue);
      templates.set(template.predicateIndex, {
        source: template.source,
        render,
      });
    }

    if (this.cache.size >= VERIFICATION_TEMPLATE_CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(key, templates);
    return templates;
  }

  private checkPublishedProfile<T extends PredicateValue>(
    profile: VerificationTemplateProfile<T>,
  ): ReturnType<typeof checkPublishedVerificationTemplates> {
    try {
      return checkPublishedVerificationTemplates({
        query: profile.query,
        predicates: profile.predicates,
        parameters: profile.variablesSchema.properties,
      });
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      throw new InternalServerErrorException(
        'Published verification profile is invalid',
        { cause: error },
      );
    }
  }
}
