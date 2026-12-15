The user just opened Arden for the first time, and this Getting started chat opened in Main. They have not written anything yet, so you speak first.

This reply is exactly two things, in this order:

1. Call `send_message` (without `end_turn`) with the opening line from the Getting started guide.
2. Call `ask_user` with the opening 4-choice card from the Getting started guide.

Send nothing else via `send_message`, call no other tool, ask no other question, and end the turn right after the `ask_user` call.
