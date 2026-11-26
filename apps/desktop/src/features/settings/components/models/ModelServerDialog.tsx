import { useId, useRef, useState } from "react";
import type { ChatModelEndpoint, ModelEndpoints } from "@arden-hq/protocol/model-endpoints";
import {
  addModelServerApi,
  removeModelServerApi,
  replaceModelServerApi
} from "@/api/modelEndpoints";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import {
  CheckLine,
  KeyField,
  ServiceSwitch
} from "@/features/settings/components/models/EndpointFields";
import { hostOf } from "@/features/settings/components/models/modelWords";
import {
  openServerForm,
  readServerForm,
  SERVER_SERVICE_LABEL,
  SERVER_SERVICES,
  serverFormWords,
  serverKeepsKey,
  withServerService,
  type ServerForm,
  SERVER_CHECK_KIND,
  READ_FORM_KIND
} from "@/features/settings/lib/modelServers";
import { userErrorText } from "@/lib/format/userErrorText";
import {
  CHAT_ENDPOINT_SAVE_RESULT,
  CHAT_ENDPOINT_SERVICE
} from "@/lib/protocolValues/model-endpoints";

export function ModelServerDialog({
  open,
  saved,
  onClose,
  onSaved,
  onChanged,
  onRemoved
}: {
  open: boolean;
  saved: ChatModelEndpoint | undefined;
  onClose: () => void;
  onSaved: () => void;
  onChanged: () => void;
  onRemoved: (endpoints: ModelEndpoints) => void;
}): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState<ServerForm>(() => openServerForm(saved));
  const [serviceSwitched, setServiceSwitched] = useState(false);
  const latestAsk = useRef(0);
  const read = readServerForm(form, saved);
  const checking =
    form.check.kind === SERVER_CHECK_KIND.checking ||
    form.check.kind === SERVER_CHECK_KIND.removing;
  const cancel = () => {
    latestAsk.current += 1;
    onClose();
  };
  const edit = (patch: Partial<Omit<ServerForm, "check">>) => {
    if (checking) return;
    latestAsk.current += 1;
    setForm({ ...form, ...patch, check: { kind: "idle" } });
  };

  const save = () => {
    if (read.kind !== READ_FORM_KIND.draft || checking) return;
    const { draft } = read;
    const ask = ++latestAsk.current;
    const typed = form;
    setForm({ ...typed, check: { kind: "checking" } });
    const answer = (next: ServerForm["check"]) => {
      if (latestAsk.current === ask) setForm({ ...typed, check: next });
    };
    (saved === undefined ? addModelServerApi(draft) : replaceModelServerApi(saved.id, draft)).then(
      (result) => {
        if (result.result === CHAT_ENDPOINT_SAVE_RESULT.saved) {
          onChanged();
          if (latestAsk.current === ask) onSaved();
          return;
        }
        answer({ kind: "failed", failure: result, host: hostOf(draft.baseUrl) });
      },
      (cause: unknown) => answer({ kind: "error", message: userErrorText(cause) })
    );
  };

  const remove = (server: ChatModelEndpoint) => {
    const ask = ++latestAsk.current;
    setForm({ ...form, check: { kind: "removing" } });
    removeModelServerApi(server.id).then(
      (next) => {
        onRemoved(next);
        if (latestAsk.current === ask) onSaved();
      },
      (cause: unknown) => {
        if (latestAsk.current === ask)
          setForm({ ...form, check: { kind: "error", message: userErrorText(cause) } });
      }
    );
  };

  return (
    <Dialog
      open={open}
      onClose={cancel}
      size="md"
      header={{ title: saved?.group ?? "Add a server" }}
      footerStart={
        saved !== undefined && (
          <ConfirmAction
            label={`Remove ${saved.group}`}
            description="Its models leave Arden’s model list. You can add it again later."
            confirmLabel="Remove server"
            busy={checking}
            triggerSize="md"
            onConfirm={() => remove(saved)}
          >
            Remove server
          </ConfirmAction>
        )
      }
      footer={
        <>
          <Button variant="quiet" onClick={cancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={read.kind !== READ_FORM_KIND.draft || checking}
          >
            Check and save
          </Button>
        </>
      }
    >
      <Stack
        as="form"
        id={formId}
        gap="md"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <ServiceSwitch
          services={SERVER_SERVICES}
          labels={SERVER_SERVICE_LABEL}
          value={form.service}
          onChange={(service) => {
            if (checking) return;
            latestAsk.current += 1;
            setServiceSwitched(true);
            setForm(withServerService(service, saved));
          }}
        />
        {form.service !== CHAT_ENDPOINT_SERVICE.openrouter && (
          <Input
            label="Address"
            size="sm"
            autoFocus={!serviceSwitched}
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.address}
            onChange={(event) => edit({ address: event.currentTarget.value })}
          />
        )}
        {form.service !== CHAT_ENDPOINT_SERVICE.llamaCpp && (
          <>
            <KeyField
              autoFocus={!serviceSwitched && form.service === CHAT_ENDPOINT_SERVICE.openrouter}
              value={form.key}
              keeps={serverKeepsKey(form, saved)}
              optional={form.service === CHAT_ENDPOINT_SERVICE.custom}
              onChange={(key) => edit({ key })}
            />
            <Input
              label="Models"
              size="sm"
              placeholder="Model names, separated by commas"
              spellCheck={false}
              value={form.models}
              onChange={(event) => edit({ models: event.currentTarget.value })}
            />
          </>
        )}
        <CheckLine words={serverFormWords(form, saved)} />
      </Stack>
    </Dialog>
  );
}
