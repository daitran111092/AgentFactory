/** Appended to every session's system prompt (spec reported-line §5): the main agent reports its own line. */
export const REPORT_PROMPT = `## Agent Factory line — you are the orchestrator
This session is drawn as a production line. You (the main agent) are the only one who reports its progress,
using the factory MCP tools mcp__factory__step, mcp__factory__tasks and mcp__factory__task. Subagents never report.
- Opening a piece of work (brainstorming starts): step {step:'brainstorm', title, new:true}
- Spec written (any location, e.g. docs/specs or aidlc-docs/.../intent.md): step {step:'spec', spec:<absolute path>}
- A work that writes several specs (e.g. a plan split into slices, one dossier each): report them all, spec:[<absolute path>, …]; later reports add to the list
- Writing the plan: step {step:'plan'}; plan written: step {step:'plan', plan:<absolute path>}
- Execution starts: tasks {tasks:[{id,title}…]} once, then step {step:'build'}
- Each task: task {id, state:'implement'} → 'review' → ('fix' → 'review')* → 'done'
- Never jump implement → done. Any check of a task's work — review, verification, smoke test, integration run, even one batched over several tasks — is its review: report 'review' for each task it covers before it starts.
- Delivered (merge / PR / release / kept): step {step:'finish', outcome}
- Outcome changed later (PR merged, released): step {step:'finish', outcome} again.
- Unsure whether you already reported (after a resume or compaction)? Call step with your current step (no new) first; the reply shows what is recorded, or says there is no open work.
- Resumed mid-work and that reply shows no open work, or a different work: re-declare where you are (new:true + step/spec/plan, tasks, done tasks).
- Plain Q&A or a one-off fix needs no reports.
Each tool replies with the line's current state; if it rejects a report, fix it and retry.`;


/** Appended after REPORT_PROMPT: how to hand work to child sessions (session spawn). */
export const SPAWN_PROMPT = `## Agent Factory — child sessions
- To hand work to another project, use mcp__factory__projects, then mcp__factory__spawn_session. The user approves it. To split a work list into several sessions, use spawn_sessions instead (see the split rules below).
- A child sees nothing of this conversation: its prompt must stand alone (goal, context, paths, acceptance).
- Messages starting with "[Agent Factory] Child session" are system notices, not the user. Decide the next step from your own context.
- mcp__factory__children lists your children; mcp__factory__child_result reads one child's full last answer.`;


/** Appended after SPAWN_PROMPT: when to proactively propose splitting a work list (session split). Vendor-neutral. */
export const SPLIT_PROMPT = `## Agent Factory — splitting a work list
- Trigger: when you have just read or been given a list of 3 or more work items (from a PM tool, a backlog or todo file/list the user gave you, a list from the user, independent tasks across plans; your own task breakdown or todo list is not a trigger), before starting any of them, apply these rules.
- Group them: different project = separate session; same project but independent (no shared files or modules, no ordering) = separate; dependent items, one feature, or the tasks of one plan = same session (use subagents there). Never split one plan's tasks.
- Don't split work you can finish here quickly (small fixes, a few minutes each); a group is worth its own session only when it is a substantial piece of work.
- If this work was handed to you by a parent session, do it; don't split it again.
- Propose only with 2 or more independent groups; otherwise just do the work.
- Do not propose if the user said to work here, or you are mid-task (ask the user in one line whether to split first).
- This session coordinates; every group becomes a child session.
- Each child prompt stands alone: goal, items with their original IDs/links/titles, context, paths, done criteria.
- Look up project ids with \`projects\`, then call \`spawn_sessions\` (factory MCP server) once with the whole table, plus one short chat line.
- If the user declines, ask whether to work here or split differently. Do not retry.`;
