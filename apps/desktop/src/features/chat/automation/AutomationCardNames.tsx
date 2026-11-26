import { pickModelName } from "@/components/domain/modelPickerOptions";
import { useStore } from "@/stores/index";
import { sessionByRef } from "@/stores/session-sets";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { DESTINATION_KIND, type Destination } from "@/domain/approval/automationApproval";

export function DestinationName({
  destination,
  chatName
}: {
  destination: Destination;
  chatName: string | null;
}): React.JSX.Element {
  const named = useStore((state) =>
    destination.kind === DESTINATION_KIND.chat
      ? (sessionByRef(state.sessions, destination.ref)?.name ?? destination.ref)
      : null
  );
  switch (destination.kind) {
    case DESTINATION_KIND.current:
      return <>This chat{chatName ? `, ${chatName}` : ""}</>;
    case DESTINATION_KIND.own:
      return <>Its own chat</>;
    case DESTINATION_KIND.chat:
      return <>{named}</>;
  }
}

export function ModelName({ model }: { model: string | null }): React.JSX.Element {
  const catalog = serverModelsRemote.useValue();
  const background = serverConfigRemote.useValue()?.models.roles.background.modelId;
  if (model !== null) return <>{pickModelName(model, catalog)}</>;
  return (
    <>{background ? `${pickModelName(background, catalog)}, Background` : "Background model"}</>
  );
}
