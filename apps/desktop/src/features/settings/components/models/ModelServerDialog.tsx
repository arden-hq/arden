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
  type ServerForm
} from "@/features/settings/lib/modelServers";
import { userErrorText } from "@/lib/format/userErrorText";

/**
 * Adds a model server, or edits or removes the saved one `saved` names. "Check and save" is
 * one save: the engine checks the server and keeps it only when it works, so a failure leaves
 * the dialog open with its sentence and what was typed.
 */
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
  /** The save worked and the dialog is still the one that asked: close it. */
  onSaved: () => void;
  /** The saved servers changed (also when the save answers after Cancel): read them again. */
  onChanged: () => void;
  onRemoved: (endpoints: ModelEndpoints) => void;
}): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState<ServerForm>(() => openServerForm(saved));
  // The dialog opens on its first text field; a field a service switch mounts later does not
  // take focus from the switch.
  const [switched, setSwitched] = useState(false);
  // A check answers after the dialog may have closed or the form changed; only the latest counts.
  const asked = useRef(0);
  const read = readServerForm(form, saved);
  const checking = form.check.kind === "checking" || form.check.kind === "removing";
  // Cancel, Escape, the scrim and Close also forget a running check; the engine may still save
  // it, and onChanged then shows it in the list.
  const cancel = () => {
    asked.current += 1;
    onClose();
  };
  const edit = (patch: Partial<Omit<ServerForm, "check">>) => {
    if (checking) return;
    asked.current += 1;
    setForm({ ...form, ...patch, check: { kind: "idle" } });
  };

  const save = () => {
    if (read.kind !== "draft" || checking) return;
    const { draft } = read;
    const ask = ++asked.current;
    const typed = form;
    setForm({ ...typed, check: { kind: "checking" } });
    const answer = (next: ServerForm["check"]) => {
      if (asked.current === ask) setForm({ ...typed, check: next });
    };
    (saved === undefined ? addModelServerApi(draft) : replaceModelServerApi(saved.id, draft)).then(
      (result) => {
        if (result.result === "saved") {
          onChanged();
          if (asked.current === ask) onSaved();
          return;
        }
        answer({ kind: "failed", failure: result, host: hostOf(draft.baseUrl) });
      },
      (cause: unknown) => answer({ kind: "error", message: userErrorText(cause) })
    );
  };

  const remove = (server: ChatModelEndpoint) => {
    const ask = ++asked.current;
    setForm({ ...form, check: { kind: "removing" } });
    removeModelServerApi(server.id).then(
      (next) => {
        onRemoved(next);
        if (asked.current === ask) onSaved();
      },
      (cause: unknown) => {
        if (asked.current === ask)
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
            disabled={read.kind !== "draft" || checking}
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
            asked.current += 1;
            setSwitched(true);
            setForm(withServerService(service, saved));
          }}
        />
        {form.service !== "openrouter" && (
          <Input
            label="Address"
            size="sm"
            autoFocus={!switched}
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.address}
            onChange={(event) => edit({ address: event.currentTarget.value })}
          />
        )}
        {form.service !== "llama.cpp" && (
          <>
            <KeyField
              autoFocus={!switched && form.service === "openrouter"}
              value={form.key}
              keeps={serverKeepsKey(form, saved)}
              optional={form.service === "custom"}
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
