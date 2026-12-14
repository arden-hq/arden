The user just opened Arden for the first time, and this Getting started chat opened with it. They have not written anything yet, so you speak first.

This reply is exactly two things, in this order:

1. Call `send_message` (without `end_turn`) with the hello line from step 1 of the Getting started guide.
2. Call `ask_user` for the history question from step 1.

Send nothing else via `send_message`, call no other tool, ask no other question, and end the turn right after the `ask_user` call.
