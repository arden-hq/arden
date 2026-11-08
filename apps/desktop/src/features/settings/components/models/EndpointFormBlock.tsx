import { CardBlock } from "@/components/layout/Layout";
import type { ReactNode } from "react";
import type { ModelEndpoint, ModelEndpointKind } from "@arden-hq/protocol/model-endpoints";
import { saveModelEndpointApi } from "@/api/modelEndpoints";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { createTabs } from "@/components/ui/Tabs";
import { SettingsLink } from "@/features/settings/components/SettingsPage";
import { hostOf } from "@/features/settings/components/models/modelWords";
import {
  checkOf,
  CUSTOM_DECISION_FORMATS,
  draftOf,
  ENDPOINT_PRESETS,
  endpointServices,
  withEndpointService,
  type DecisionFormat,
  type EndpointForm,
  type EndpointService
} from "@/features/settings/lib/endpointForm";

const { Tabs: ServiceTabs, Tab: ServiceTab } = createTabs<EndpointService>();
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

function checkLine(kind: ModelEndpointKind, form: EndpointForm, filled: boolean): ReactNode {
  switch (form.check.kind) {
    case "checking":
      return <span className="dp-running-text">Checking…</span>;
    case "works":
      if (kind === "search") return "Works. Reads text pages.";
      return form.check.input === "text+image"
        ? "Works. Reads images too."
        : "Text works. Image check failed.";
    case "refused":
      return <span className="model-bad">The service did not accept the key.</span>;
    case "format":
      return (
        <span className="model-bad">
          {kind === "search"
            ? "The answer was not in the OpenAI embeddings format."
            : "The answer was not in this format."}
        </span>
      );
    case "unreachable":
      return <span className="model-bad">{`Arden could not reach ${hostOf(form.url)}.`}</span>;
    case "empty":
      if (filled) return "";
      if (form.url === "" || form.model === "") return "Add the address and the model to check.";
      return form.header ? "Add the header to check." : "Add the key to check.";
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
}) {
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
        if (result.result === "saved") onSaved(result.endpoint);
      },
      () => onChange({ ...form, check: { kind: "unreachable" } })
    );
  };
  return (
    <CardBlock kind="joined-form">
      <LabeledField label="Service">
        <ServiceTabs
          variant="segmented"
          size="sm"
          fill
          value={form.service}
          label="Service"
          onChange={(service) => onChange(withEndpointService(form, kind, service, saved))}
        >
          {endpointServices(kind).map((service) => (
            <ServiceTab key={service} value={service}>
              {SERVICE_LABEL[service]}
            </ServiceTab>
          ))}
        </ServiceTabs>
      </LabeledField>
      {/* A preset fills the address and the format; only a custom service asks for them. */}
      {form.service === "custom" && (
        <>
          <Input
            label="Address"
            size="sm"
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.url}
            onChange={(e) => edit({ url: e.currentTarget.value })}
          />
          {kind === "search" ? (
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
          <span className="model-header">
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
          </span>
        </LabeledField>
      ) : (
        <Input
          label="Key"
          size="sm"
          type="password"
          placeholder="Paste the key"
          value={form.key}
          onChange={(e) => edit({ key: e.currentTarget.value })}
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
      <div className="model-form-foot">
        <div className="model-check-line">
          <BlurSwap swapKey={`${form.check.kind}${String(filled)}`}>
            {checkLine(kind, form, filled) || " "}
          </BlurSwap>
        </div>
        <SettingsLink onClick={() => edit({ header: !form.header })}>
          {form.header ? "Use a key" : "Use a header"}
        </SettingsLink>
        <Button size="sm" disabled={!filled || form.check.kind === "checking"} onClick={check}>
          Check
        </Button>
      </div>
    </CardBlock>
  );
}
