/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/spaces/components/SpaceRoom.tsx"],
    forbid: [
      "Identifier[name=/^(PeekSurface|SidebarToggle|AgentPresence|OpenLoops|SpaceLivenessLine|spaceWorkerState|spaceWorkerChecked|hideHeader|RISE_IN)$/]",
      "JSXIdentifier[name=/^(PeekSurface|SidebarToggle|AgentPresence|OpenLoops|SpaceLivenessLine)$/]",
      "Literal[value=/space-room__(header|strip)|Open conversation|Space overview/]",
      "TemplateElement[value.raw=/space-room__(header|strip)|Open conversation|Space overview/]",
      "JSXText[value=/Open conversation|Space overview/]"
    ].join(", "),
    message:
      "The Space room is its conversation: the chat's header carries the Space; the shared inspector carries the rest."
  }
];
