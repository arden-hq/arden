

export const explainerLead =
  "^\\s*(Lets (you|Arden|a|the|me)|Allows (you|Arden)|Helps (you|Arden)|Use this (to|setting|option|toggle)|Here you can|You can use this)\\b|^\\s*This (setting|option|page|section|panel|menu|control|button|toggle|field) (lets|allows|controls|shows|is used|helps|decides|sets)\\b"

export const explainerGerund = "^\\s*[A-Z][a-z]+ing (moves|lets|makes|removes|deletes) (the|a|it|you|your)\\b"

export const explainerLimit = "\\b(isn[’']t|aren[’']t|is not|are not) supported here\\b"

export const explainerFooter = "^\\s*(All|Every) [a-z ]+ (from|across|in) (all|every) "

export const explainerRestatement =
  "^(How (many|much|wide|strongly|long|often)|Size of|Shape of|Color for|Where [a-z ]+ open)\\b"

export const threeDots = "[A-Za-z0-9)]\\.\\.\\.(?![A-Za-z.])"

export const threeDotsMessage = 'Write the ellipsis as one character, "…", never three dots (docs/copy.md).'

export const dotChain = " · "

export const dotChainMessage =
  'No chains of fragments joined by dots ("foo · bar"). Write one short plain sentence (docs/copy.md).'

export const approvalWording = "\\bApprove or reject\\b"

export const approvalWordingMessage =
  'Permission decisions use "Allow once" and "Deny", never "Approve or reject" (docs/copy.md).'

export const genericButtonLabel = "^\\s*(Continue|OK)\\s*$"

export const genericButtonLabelMessage =
  'A button names its result, never "Continue" or "OK" (docs/copy.md).'

export const explainerMessage =
  "Names, sizes and states only: a line that explains what a control does or how a thing works is removed (docs/copy.md, House rules). Keep real guidance an interactive mode needs, an empty state that says what is empty, and errors."
