import { CardBlock, FieldPair, Stack } from "@/components/layout/Layout";
import type { ModelEndpoint, ModelEndpointKind } from "@arden-hq/protocol/model-endpoints";
import { saveModelEndpointApi } from "@/api/modelEndpoints";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { createTabs } from "@/components/ui/Tabs";
import { SettingsLink } from "@/features/settings/components/SettingsPage";
import {
  CheckLine,
  KeyField,
  ServiceSwitch
} from "@/features/settings/components/models/EndpointFields";
import { hostOf } from "@/features/settings/components/models/modelWords";
import {
  badWords,
  CHECKING,
  hintWords,
  KEY_REFUSED,
  keepsKey,
  missingWords,
  unreachableWords,
  type CheckWords
} from "@/features/settings/lib/endpointCheck";
import {
  checkOf,
  CUSTOM_DECISION_FORMATS,
  draftOf,
  ENDPOINT_PRESETS,
  endpointServices,
  savedKeyAt,
  withEndpointService,
  type DecisionFormat,
  type EndpointForm,
  type EndpointService,
  ENDPOINT_CHECK_KIND,
  ENDPOINT_SERVICE
} from "@/features/settings/lib/endpointForm";
import {
  MODEL_ENDPOINT_INPUT,
  MODEL_ENDPOINT_KIND,
  MODEL_ENDPOINT_SAVE_RESULT
} from "@/lib/protocolValues/model-endpoints";

const { Tabs: FormatTabs, Tab: FormatTab } = createTabs<DecisionFormat>();

const SERVICE_LABEL: Record<EndpointService, string> = {
  jev: ENDPOINT_PRESETS.jev.label,
  openrouter: ENDPOINT_PRESETS.openrouter.label,
  custom: "Custom"
};

const FORMAT_LABEL: Record<(typeof CUSTOM_DECISION_FORMATS)[number], string> = {
  "openai-decisions": "OpenAI Decisions",
  systemone: "Jev native"
};

function checkLine(
  kind: ModelEndpointKind,
  form: EndpointForm,
  filled: boolean
): CheckWords | undefined {
  switch (form.check.kind) {
    case ENDPOINT_CHECK_KIND.checking:
      return CHECKING;
    case ENDPOINT_CHECK_KIND.works:
      if (kind === MODEL_ENDPOINT_KIND.search) return hintWords("Works. Reads text pages.");
      return hintWords(
        form.check.input === MODEL_ENDPOINT_INPUT.textImage
          ? "Works. Reads images too."
          : "Text works. Image check failed."
      );
    case ENDPOINT_CHECK_KIND.refused:
      return KEY_REFUSED;
    case ENDPOINT_CHECK_KIND.format:
      return badWords(
        kind === MODEL_ENDPOINT_KIND.search
          ? "The answer was not in the OpenAI embeddings format."
          : "The answer was not in this format."
      );
    case ENDPOINT_CHECK_KIND.unreachable:
      return unreachableWords(hostOf(form.url));
    case ENDPOINT_CHECK_KIND.empty:
      if (filled) return undefined;
      if (form.url === "" || form.model === "") return missingWords(["the address", "the model"]);
      return missingWords([form.header ? "the header" : "the key"]);
  }
}

export function EndpointFormBlock({
  kind,
  form,
  saved,
  onChange,
  onSaved
}: {
  kind: ModelEndpointKind;
  form: EndpointForm;
  saved: ModelEndpoint | null;
  onChange: (next: EndpointForm) => void;
  onSaved: (endpoint: ModelEndpoint) => void;
}): React.JSX.Element {
  const edit = (patch: Partial<EndpointForm>) =>
    onChange({ ...form, ...patch, check: { kind: "empty" } });
  const draft = draftOf(form, kind, saved);
  const filled = draft !== undefined;
  const check = () => {
    if (draft === undefined) return;
    onChange({ ...form, check: { kind: "checking" } });
    saveModelEndpointApi(kind, draft).then(
      (result) => {
        onChange({ ...form, check: checkOf(result) });
        if (result.result === MODEL_ENDPOINT_SAVE_RESULT.saved) onSaved(result.endpoint);
      },
      () => onChange({ ...form, check: { kind: "unreachable" } })
    );
  };
  return (
    <CardBlock kind="joined-form">
      <ServiceSwitch
        services={endpointServices(kind)}
        labels={SERVICE_LABEL}
        value={form.service}
        onChange={(service) => onChange(withEndpointService(form, kind, service, saved))}
      />
      {form.service === ENDPOINT_SERVICE.custom && (
        <>
          <Input
            label="Address"
            size="sm"
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.url}
            onChange={(e) => edit({ url: e.currentTarget.value })}
          />
          {kind === MODEL_ENDPOINT_KIND.search ? (
            <Input label="Format" size="sm" readOnly value="OpenAI embeddings" />
          ) : (
            <LabeledField label="Format">
              <FormatTabs
                variant="segmented"
                size="sm"
                fill
                value={form.format}
                label="Format"
                onChange={(format) => edit({ format })}
              >
                {CUSTOM_DECISION_FORMATS.map((format) => (
                  <FormatTab key={format} value={format}>
                    {FORMAT_LABEL[format]}
                  </FormatTab>
                ))}
              </FormatTabs>
            </LabeledField>
          )}
        </>
      )}
      {form.header ? (
        <LabeledField label="Header">
          <FieldPair split="wide-end">
            <Input
              size="sm"
              placeholder="Name"
              spellCheck={false}
              aria-label="Header name"
              value={form.headerName}
              onChange={(e) => edit({ headerName: e.currentTarget.value })}
            />
            <Input
              size="sm"
              type="password"
              placeholder="Value"
              aria-label="Header value"
              value={form.headerValue}
              onChange={(e) => edit({ headerValue: e.currentTarget.value })}
            />
          </FieldPair>
        </LabeledField>
      ) : (
        <KeyField
          value={form.key}
          keeps={keepsKey({ url: form.url, savedKeyAt: savedKeyAt(saved) })}
          onChange={(key) => edit({ key })}
        />
      )}
      <Input
        label="Model"
        size="sm"
        placeholder="Model name"
        spellCheck={false}
        value={form.model}
        onChange={(e) => edit({ model: e.currentTarget.value })}
      />
      <Stack row nowrap gap="md">
        <CheckLine words={checkLine(kind, form, filled)} />
        <SettingsLink onClick={() => edit({ header: !form.header })}>
          {form.header ? "Use a key" : "Use a header"}
        </SettingsLink>
        <Button
          size="sm"
          disabled={!filled || form.check.kind === ENDPOINT_CHECK_KIND.checking}
          onClick={check}
        >
          Check
        </Button>
      </Stack>
    </CardBlock>
  );
}
