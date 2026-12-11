---
name: requirement-issue-intake
description: Turns a feature request into a brief and proposed GitHub issues in the Requirement to PR playbook.
disable-model-invocation: true
playbook-capabilities: []
metadata:
  apex:
    skill-type: interactive
    output-kind: github-issues@1
---

# Requirement to GitHub issues

Start by asking what the requester wants to change. A playbook kickoff is not a requirement. Wait for the person's answer before proposing work; never ask them to create or identify a GitHub issue.

Use the conversation to identify who needs the change, what they should be able to do, what is out of scope, and how to tell it works. Ask one focused question at a time, only when its answer would change the scope or acceptance criteria. For a clear request, go straight to the proposal.

Draft one primary issue. Put the requirement, scope and testable acceptance criteria in its Markdown body. For distinct pieces of a larger change, add up to five related issues with their own outcomes. Do not split out routine design, testing or review: later steps do those for every change. The primary issue represents the single PR being requested.

When ready, show the proposed titles and scopes in plain language. End the **same reply** with one fenced `json` block containing the exact titles and bodies to publish, followed by `READY FOR APPROVAL` on its own final line. This sends the draft to the requester's approval screen; it does not file anything. Never include the marker on an opening question or a clarification.

Example final block for a small request:

```json
{"title":"Export filtered releases to CSV","body":"Let release managers download the releases matching their active filters.\n\nAcceptance criteria:\n- The CSV contains only matching releases.\n- An empty result produces a header-only CSV.","children":[]}
```
READY FOR APPROVAL

Use only `title`, `body`, and optional `children`. Each child has only `title` and `body`. Keep titles nonempty and on one line (at most 256 characters), bodies under 16,000 characters, and the complete JSON under 64 KiB. No issue creation, code edits or PR actions belong in this chat.
