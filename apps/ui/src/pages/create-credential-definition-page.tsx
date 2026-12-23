import {
  AlertDialog,
  Button,
  Heading,
  InlineAlert,
  Modal,
} from '@bcgov/design-system-react-components';
import {
  startTransition,
  useCallback,
  useEffect,
  useId,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';

import { AccessDenied } from '@/components/common/access-denied';
import { BackLink } from '@/components/common/back-link';
import { ArrowLeftIcon, ArrowRightIcon } from '@/components/common/icons';
import { LoadingMessage } from '@/components/common/query-status';
import { notify } from '@/components/common/sonner';
import { WizardSteps } from '@/components/common/wizard-steps';
import {
  AttributesStep,
  type Attribute,
} from '@/components/credential-definition/attributes-step';
import { ReviewStep } from '@/components/credential-definition/review-step';
import { DetailsStep } from '@/components/credential-definition/details-step';
import { ApiError } from '@/lib/api/errors';
import { useConnectors } from '@/lib/api/queries/connectors';
import {
  useCreateCredentialDefinition,
  useCredentialDefinition,
  useRegisterCredentialDefinition,
  useUpdateCredentialDefinition,
} from '@/lib/api/queries/credential-definitions';
import type { CredentialDefinitionRegistrationOperation } from '@/lib/api/resources/credential-definitions';
import { useTenant } from '@/lib/api/queries/tenants';
import { useAuth } from '@/lib/auth/context';
import { hasScope, TENANT_ADMIN_SCOPE } from '@/lib/auth/scopes';
import { useWorkingTenant } from '@/lib/tenant/active-tenant';

type SemanticAttributeType = Attribute['type'];

// Indy ledgers reject a schema version unless it is two or three
// dot-separated numbers.
const SCHEMA_VERSION_PATTERN = /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){1,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function semanticType(value: unknown): SemanticAttributeType {
  const type = isRecord(value) ? value.type : value;
  return type === 'integer' || type === 'number' || type === 'boolean'
    ? type
    : 'string';
}
interface CreateCredentialDefinitionPageProps {
  embedded?: boolean;
  onExit?: () => void;
  exitLabel?: string;
  onRegistrationStarted?: (
    operation: CredentialDefinitionRegistrationOperation,
  ) => void;
}

export function CreateCredentialDefinitionPage({
  embedded = false,
  onExit,
  exitLabel,
  onRegistrationStarted,
}: CreateCredentialDefinitionPageProps = {}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { tenant } = useWorkingTenant();
  const canManage = hasScope(user, TENANT_ADMIN_SCOPE);
  const connectorsQuery = useConnectors(tenant?.id, { enabled: canManage });
  const tenantQuery = useTenant(tenant?.id, { enabled: canManage });
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [embeddedDraftId, setEmbeddedDraftId] = useState<string | null>(null);
  const embeddedDraftStorageKey =
    embedded && tenant?.id
      ? `tenant-onboarding:credential-definition-draft:${tenant.id}`
      : null;
  const storedEmbeddedDraftId = embeddedDraftStorageKey
    ? sessionStorage.getItem(embeddedDraftStorageKey)
    : null;
  const draftId = embedded
    ? (embeddedDraftId ?? storedEmbeddedDraftId)
    : searchParams.get('id');
  const draftQuery = useCredentialDefinition(tenant?.id, draftId, {
    enabled: canManage,
  });
  const createMutation = useCreateCredentialDefinition(tenant?.id);
  const registerMutation = useRegisterCredentialDefinition(tenant?.id);
  const updateMutation = useUpdateCredentialDefinition(tenant?.id);
  const steps = [
    t('credentialDefinitions.setup.identity'),
    t('credentialDefinitions.attributes.stepTitle'),
    t('credentialDefinitions.review.title'),
  ];
  const attributeIdPrefix = useId();
  const duplicateWarningId = useId();
  const [step, setStep] = useState(0);
  const [isPublishConfirmationOpen, setPublishConfirmationOpen] =
    useState(false);
  const [showDetailsErrors, setShowDetailsErrors] = useState(false);
  const [showAttributesError, setShowAttributesError] = useState(false);
  const [loadedDraftId, setLoadedDraftId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  const [description, setDescription] = useState('');
  const [attributes, setAttributes] = useState<Attribute[]>(() => [
    { id: `${attributeIdPrefix}-initial`, name: '', type: 'string' },
  ]);
  const [chosenConnectorId, setChosenConnectorId] = useState<string | null>(
    null,
  );
  const leaveEditor = useCallback(() => {
    if (embedded && onExit) {
      onExit();
    } else {
      void navigate(`/tenants/${tenant?.id}/credential-definitions`);
    }
  }, [embedded, navigate, onExit, tenant?.id]);

  useEffect(() => {
    const definition = draftQuery.data;
    if (!canManage || !draftId || !definition || loadedDraftId === draftId)
      return;
    if (definition.status !== 'draft') {
      notify.danger(t('credentialDefinitions.wizard.draftNotEditable'));
      leaveEditor();
      return;
    }
    if (definition.format !== 'anoncreds') {
      notify.danger(t('credentialDefinitions.wizard.unsupportedFormat'));
      leaveEditor();
      return;
    }

    startTransition(() => {
      const schemaDefinition = definition.schema_definition ?? {};
      const attributeNames = schemaDefinition.attr_names;
      const propertySchemas = schemaDefinition.properties;
      const semanticTypes = schemaDefinition.attributes;
      setName(definition.name ?? '');
      setVersion(definition.version ?? '');
      setDescription(
        typeof definition.metadata?.description === 'string'
          ? definition.metadata.description
          : '',
      );
      const draftAttributes = Array.isArray(attributeNames)
        ? attributeNames
            .filter(
              (attributeName: unknown): attributeName is string =>
                typeof attributeName === 'string',
            )
            .map((attributeName, index) => ({
              id: `${draftId}-${index}`,
              name: attributeName,
              type: 'string' as const,
            }))
        : Object.entries(
            isRecord(propertySchemas)
              ? propertySchemas
              : isRecord(semanticTypes)
                ? semanticTypes
                : {},
          ).map(([attributeName, declaration], index) => ({
            id: `${draftId}-${index}`,
            name: attributeName,
            type: semanticType(declaration),
          }));
      setAttributes(
        draftAttributes.length > 0
          ? draftAttributes
          : [{ id: `${draftId}-initial`, name: '', type: 'string' }],
      );
      setChosenConnectorId(definition.connector_id ?? null);
      setLoadedDraftId(draftId);
    });
  }, [canManage, draftId, draftQuery.data, leaveEditor, loadedDraftId, t]);

  useEffect(() => {
    if (canManage && draftQuery.isError) {
      notify.danger(t('credentialDefinitions.wizard.draftLoadFailed'));
      leaveEditor();
    }
  }, [canManage, draftQuery.isError, leaveEditor, t]);
  const activeConnectors = (connectorsQuery.data?.data ?? []).filter(
    (connector) => connector.active === true,
  );
  const defaultConnectorId = tenantQuery.data?.config?.default_connector;
  const connectorId =
    chosenConnectorId ??
    activeConnectors.find((connector) => connector.id === defaultConnectorId)
      ?.id ??
    activeConnectors[0]?.id ??
    '';

  const selectedConnector = activeConnectors.find(
    (connector) => connector.id === connectorId,
  );
  const details = {
    credentialName: name,
    version,
    ...(description.trim() ? { description } : {}),
    connectorName: selectedConnector?.name ?? t('connectors.unnamed'),
    connectorUrl: selectedConnector?.endpoint_url,
    format: t('credentialDefinitions.setup.anoncreds'),
  };
  const namedAttributes = attributes.filter((attribute) =>
    attribute.name.trim(),
  );
  const attributeNames = namedAttributes.map((attribute) =>
    attribute.name.trim(),
  );
  const duplicateAttributeNames = new Set(
    attributeNames.filter((attributeName, index) =>
      attributeNames.includes(attributeName, index + 1),
    ),
  );
  const hasDuplicateAttributes = duplicateAttributeNames.size > 0;

  const trimmedName = name.trim();
  const trimmedVersion = version.trim();
  const isNameValid = trimmedName.length > 0;
  const isVersionValid = SCHEMA_VERSION_PATTERN.test(trimmedVersion);
  const isSetupValid =
    isNameValid && isVersionValid && selectedConnector?.id !== undefined;
  const handleDetailsNext = () => {
    if (!isSetupValid) {
      setShowDetailsErrors(true);
      return;
    }
    setStep(1);
  };
  const handleAttributesNext = () => {
    if (namedAttributes.length === 0) {
      setShowAttributesError(true);
      return;
    }
    setShowAttributesError(false);
    setStep(2);
  };

  const canSave = isSetupValid && !hasDuplicateAttributes;
  const canPublish = canSave && namedAttributes.length > 0;

  const createDefinition = (
    status: 'draft' | 'published',
    exitAfterSave = false,
  ) => {
    if (hasDuplicateAttributes) {
      notify.danger(t('credentialDefinitions.attributes.duplicateNamesMsg'));
      return;
    }
    if (!isSetupValid || !selectedConnector?.id) return;
    const trimmedName = name.trim();
    const trimmedVersion = version.trim();
    const schemaDefinition = {
      attributes: Object.fromEntries(
        namedAttributes.map((attribute) => [
          attribute.name.trim(),
          attribute.type,
        ]),
      ),
      schema_name: trimmedName,
      schema_version: trimmedVersion,
      version: trimmedVersion,
    };
    const metadata = { ...(draftQuery.data?.metadata ?? {}) };
    if (description.trim()) metadata.description = description.trim();
    else delete metadata.description;

    const onError = (error: Error) => {
      notify.danger(
        error instanceof ApiError
          ? error.message
          : status === 'draft'
            ? t('credentialDefinitions.wizard.couldNotSaveDraft')
            : t('credentialDefinitions.wizard.couldNotPublish'),
      );
    };

    const request = {
      name: trimmedName,
      connector_id: selectedConnector.id,
      status,
      schema: { definition: schemaDefinition },
      options:
        draftQuery.data?.options?.format === 'anoncreds'
          ? draftQuery.data.options
          : {
              format: 'anoncreds' as const,
              tag: 'default',
              status: { revocation: { enabled: true } },
            },
      ...(Object.keys(metadata).length > 0 && { metadata }),
    };
    const draftUpdate = {
      name: trimmedName,
      status: 'draft' as const,
      schema_definition: schemaDefinition,
      connector_id: selectedConnector.id,
      metadata,
    };
    const finishDraftSave = (definitionId: string | undefined) => {
      notify.success(
        t(
          draftId
            ? 'credentialDefinitions.notifications.draftUpdated'
            : 'credentialDefinitions.notifications.draftSaved',
        ),
      );
      if (embedded && definitionId) {
        setEmbeddedDraftId(definitionId);
        if (embeddedDraftStorageKey) {
          sessionStorage.setItem(embeddedDraftStorageKey, definitionId);
        }
      }
      if (exitAfterSave) {
        leaveEditor();
      } else if (!embedded && !draftId && definitionId) {
        void navigate(
          `/tenants/${tenant?.id}/credential-definitions/create-or-edit?id=${encodeURIComponent(definitionId)}`,
          { replace: true },
        );
      }
    };

    if (status === 'draft') {
      if (draftId) {
        updateMutation.mutate(
          { credentialDefinitionId: draftId, body: draftUpdate },
          {
            onSuccess: (definition) => finishDraftSave(definition.id),
            onError,
          },
        );
      } else {
        createMutation.mutate(request, {
          onSuccess: (definition) => finishDraftSave(definition.id),
          onError,
        });
      }
      return;
    }

    const register = () =>
      registerMutation.mutate(request, {
        onSuccess: (operation) => {
          notify.success(t('credentialDefinitions.wizard.registrationStarted'));
          if (embedded) {
            if (embeddedDraftStorageKey) {
              sessionStorage.removeItem(embeddedDraftStorageKey);
            }
            onRegistrationStarted?.(operation);
          } else leaveEditor();
        },
        onError,
      });
    if (draftId) {
      updateMutation.mutate(
        { credentialDefinitionId: draftId, body: draftUpdate },
        { onSuccess: register, onError },
      );
    } else {
      register();
    }
  };

  const isSaving =
    createMutation.isPending ||
    registerMutation.isPending ||
    updateMutation.isPending;

  const saveDraft = () => {
    if (canSave) createDefinition('draft');
  };

  const saveForLater = () => {
    if (embedded) {
      if (canSave) createDefinition('draft', true);
      return;
    }
    leaveEditor();
  };

  const publish = () => {
    if (canPublish) setPublishConfirmationOpen(true);
  };

  const confirmPublish = () => {
    if (!canPublish || isSaving) return;
    setPublishConfirmationOpen(false);
    createDefinition('published');
  };

  if (!canManage) {
    return (
      <AccessDenied
        title={t('credentialDefinitions.title')}
        headingLevel={1}
        description={t('credentialDefinitions.forbidden')}
      />
    );
  }

  if (draftId && (draftQuery.isLoading || loadedDraftId !== draftId)) {
    return (
      <LoadingMessage>
        {t('credentialDefinitions.wizard.loadingDraft')}
      </LoadingMessage>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-(--layout-margin-xlarge)">
      {!embedded && (
        <div className="flex flex-col gap-(--layout-margin-medium)">
          <BackLink to={`/tenants/${tenant?.id}/credential-definitions`}>
            {t('credentialDefinitions.wizard.backToList')}
          </BackLink>
          <Heading level={1}>
            {draftId
              ? t('credentialDefinitions.wizard.editTitle')
              : t('credentialDefinitions.wizard.newTitle')}
          </Heading>
        </div>
      )}
      <WizardSteps
        steps={steps}
        currentStep={step}
        label={t('credentialDefinitions.wizard.progress')}
      />
      <div className="flex w-full flex-col gap-(--layout-margin-xlarge) rounded-(--layout-border-radius-large) border border-(--surface-color-border-default) bg-(--surface-color-background-white) px-(--layout-padding-xlarge) pt-(--layout-padding-large) pb-(--layout-padding-xlarge)">
        {/* Kept mounted so entered values survive moving between steps. */}
        <div hidden={step !== 0} className="flex flex-col gap-5">
          <DetailsStep
            name={name}
            nameInvalid={showDetailsErrors && !isNameValid}
            onNameChange={setName}
            version={version}
            versionInvalid={
              !isVersionValid && (showDetailsErrors || Boolean(trimmedVersion))
            }
            onVersionChange={setVersion}
            description={description}
            onDescriptionChange={setDescription}
            connectors={activeConnectors}
            connectorId={connectorId}
            connectorInvalid={showDetailsErrors && !selectedConnector}
            defaultConnectorId={
              typeof defaultConnectorId === 'string'
                ? defaultConnectorId
                : undefined
            }
            onConnectorChange={setChosenConnectorId}
          />
        </div>
        {/* Kept mounted so the attribute list survives moving between steps. */}
        <div hidden={step !== 1}>
          <AttributesStep
            attributes={attributes}
            duplicateNames={duplicateAttributeNames}
            duplicateWarningId={duplicateWarningId}
            onChange={setAttributes}
          />
        </div>
        {step === 2 && (
          <ReviewStep
            details={details}
            attributes={namedAttributes}
            onEditDetails={() => setStep(0)}
            onEditAttributes={() => setStep(1)}
          />
        )}
      </div>
      {step === 0 && showDetailsErrors && !isSetupValid && (
        <InlineAlert
          variant="danger"
          role="alert"
          title={t('credentialDefinitions.wizard.detailsErrorTitle')}
          description={t('credentialDefinitions.wizard.detailsErrorMsg')}
        />
      )}
      {step === 1 && showAttributesError && namedAttributes.length === 0 && (
        <InlineAlert
          variant="danger"
          role="alert"
          title={t('credentialDefinitions.wizard.attributesRequiredTitle')}
          description={t('credentialDefinitions.wizard.attributesRequired')}
        />
      )}
      {hasDuplicateAttributes && (
        <div id={duplicateWarningId}>
          <InlineAlert
            variant="danger"
            role="alert"
            title={t('credentialDefinitions.attributes.duplicateNamesTitle')}
            description={t(
              'credentialDefinitions.attributes.duplicateNamesMsg',
            )}
          />
        </div>
      )}
      {step === 2 && !canPublish && (
        <p
          role="status"
          className="text-small-body font-bold text-(--typography-color-danger)"
        >
          {t('credentialDefinitions.wizard.publishRequirements')}
        </p>
      )}
      <div className="flex items-center justify-between">
        <div>
          {step !== 0 && (
            <Button
              variant="secondary"
              isDisabled={isSaving}
              onPress={() => setStep(step - 1)}
            >
              <ArrowLeftIcon className="size-5" />
              {t('credentialDefinitions.wizard.previous')}
            </Button>
          )}
        </div>
        <div className="flex gap-3">
          <Button
            variant="tertiary"
            isDisabled={isSaving || (embedded && !canSave)}
            onPress={saveForLater}
          >
            {exitLabel ?? t('credentialDefinitions.wizard.cancel')}
          </Button>
          {step === 0 && (
            <>
              <Button
                variant="secondary"
                isDisabled={!canSave || isSaving}
                onPress={saveDraft}
              >
                {isSaving
                  ? t('credentialDefinitions.wizard.savingDraft')
                  : t('credentialDefinitions.wizard.saveDraft')}
              </Button>
              <Button isDisabled={isSaving} onPress={handleDetailsNext}>
                {t('credentialDefinitions.wizard.nextAttributes')}
                <ArrowRightIcon className="size-5" />
              </Button>
            </>
          )}
          {step === 1 && (
            <>
              <Button
                variant="secondary"
                isDisabled={!canSave || isSaving}
                onPress={saveDraft}
              >
                {isSaving
                  ? t('credentialDefinitions.wizard.savingDraft')
                  : t('credentialDefinitions.wizard.saveDraft')}
              </Button>
              <Button
                isDisabled={!canSave || isSaving}
                onPress={handleAttributesNext}
              >
                {t('credentialDefinitions.wizard.nextReview')}
                <ArrowRightIcon className="size-5" />
              </Button>
            </>
          )}
          {step === 2 && (
            <>
              <Button
                variant="secondary"
                isDisabled={!canSave || isSaving}
                onPress={() => createDefinition('draft', true)}
              >
                {isSaving
                  ? t('credentialDefinitions.wizard.savingDraft')
                  : t('credentialDefinitions.wizard.saveAndExit')}
              </Button>
              <Button isDisabled={!canPublish || isSaving} onPress={publish}>
                {isSaving
                  ? t('credentialDefinitions.wizard.publishing')
                  : t('credentialDefinitions.wizard.publish')}
              </Button>
            </>
          )}
        </div>
      </div>
      {isPublishConfirmationOpen && (
        <Modal
          isOpen
          isDismissable={!isSaving}
          onOpenChange={(open) => {
            if (!open && !isSaving) setPublishConfirmationOpen(false);
          }}
        >
          <AlertDialog
            variant="warning"
            role="alertdialog"
            aria-label={t(
              'credentialDefinitions.wizard.publishConfirmation.title',
            )}
            title={t('credentialDefinitions.wizard.publishConfirmation.title')}
            buttons={[
              <Button
                key="cancel"
                variant="secondary"
                isDisabled={isSaving}
                onPress={() => setPublishConfirmationOpen(false)}
              >
                {t('common.cancel')}
              </Button>,
              <Button
                key="confirm"
                isDisabled={isSaving || !canPublish}
                onPress={confirmPublish}
              >
                {t('credentialDefinitions.wizard.publishConfirmation.confirm')}
              </Button>,
            ]}
          >
            <p>{t('credentialDefinitions.wizard.publishConfirmation.body')}</p>
          </AlertDialog>
        </Modal>
      )}
    </div>
  );
}
