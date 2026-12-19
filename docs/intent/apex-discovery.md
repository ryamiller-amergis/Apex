# Apex Discovery — Statement of intent

**Status:** Confirmed vision, user experience, and architectural direction · December 11, 2026

Help Amergis teams reduce operating costs and time spent on daily work. Teams should be able to start by describing their work, without having to propose a solution.

Apex Discovery will use AI to learn how teams work, compare ways to improve that work, and help teams act on their decisions. What teams learn after delivery should improve both the current solution and future ones.

## Work through conversation

Department leaders and employees enter a dedicated Discovery experience without engineering menus or project setup. People who work in both Discovery and Delivery can switch between them.

Users work through conversation with one AI consultant. A workspace alongside the conversation keeps workflows, assessments, proposals, and decisions available for review and editing. No one needs to search a chat transcript to find an agreed decision.

The consultant coordinates specialist agents in the background. They study processes, maintain knowledge, research industry practices, estimate costs, compare solutions, and evaluate outcomes. Users set the goal and approve the scope of research without having to manage individual agents.

## Understand the work

Start by asking, **“What does your department want to accomplish?”** Recommend combining interviews with research across approved sources. Teams can also choose either path alone. Both produce a working description that employees can review and correct.

### Interview-led intake

Start with the department leader. Capture the team's goals, responsibilities, known problems, and constraints. Identify the roles that can explain how the work happens.

Invite employees to walk through real tasks in guided interviews. Ask what starts each task, which systems they use, and who they contact. Capture what they check, how they make decisions, and when they need help. Record frequency, time spent, delays, exceptions, and rework.

Employees can switch between voice and text, upload documents, share a screen, or demonstrate a task with a recording. They can invite Apex to meetings with participant consent. During the conversation, they can point directly to a mailbox, folder, report, or other source of evidence.

### Agent-led intake from existing work

The longer-term goal is for a team of AI agents to reconstruct a workflow before anyone has to explain it from scratch. The department identifies the outcome it wants to improve. Agents examine only the sources and records approved for that purpose, within existing access permissions.

Potential sources include Outlook, Teams, SharePoint, ServiceNow, OneDrive, Power BI, databases, and third-party systems. Agents can compare training materials and written procedures with examples of daily work. They trace triggers, handoffs, decisions, delays, exceptions, and outcomes across systems.

Distinguish a one-time review from permission to follow changes over time. For ongoing connections, agents retain source references and flag changes that could affect earlier findings.

For example, a ServiceNow ticket history might show that a request repeatedly returns to the same queue. A SharePoint guide might describe only one review. The agents can show both sources and ask the team what triggers another review.

Agents distinguish observations from inferences, cite the supporting records, and ask focused questions where evidence conflicts or cannot explain a decision. Employees verify the workflow before agents use it as shared guidance.

As new examples and corrections become available, agents can revisit assumptions and propose updates to the knowledge they use for daily tasks. This learning does not require retraining the underlying AI model.

## Build knowledge that teams can reuse

Knowledge can belong to a team, a department, or several departments that share a process. For example, Recruiting, Credentialing, and Payroll could share a description of clinician onboarding while keeping their own procedures separate.

People and applications should use only the knowledge they have permission to access. Keep the source of each claim clear:

- **Internal knowledge:** Employees and process owners verify how Amergis works and which rules apply.
- **External evidence:** AI cites trusted public research, benchmarks, and practices from industry leaders. It explains where the comparison applies and where it may not.
- **AI suggestions:** AI uses that evidence to ask better questions and suggest alternatives. A suggestion does not establish an Amergis policy.

## Let the team decide when to explore solutions

Maintain a department assessment as interviews progress. Summarize known problems, possible causes, gaps in the evidence, and opportunities to improve. Let the team correct the assessment and decide when it has provided enough context.

The department leader can select **Start Solution Conversation** or ask the consultant to explore a specific problem at any time. Discovery stays open. A department can investigate one process, evaluate a second solution, and track delivery of a third.

Confirm the desired outcome and ask about gaps that could change the recommendation. Compare two or three practical options. Consider changing a process, using an existing tool, automating a task, adding AI assistance, or building a custom application.

Explain the recommendation, trade-offs, risks, implementation costs, ongoing costs, and expected benefits. Show the assumptions behind each estimate. Let the team challenge those assumptions and refine the options before choosing a direction.

Show how daily work would change. Include interactive prototypes for software options and demonstrations of proposed AI assistance where applicable. Let employees try the proposed workflow and request changes before the department commits.

## Act on the decision

Apex prepares a **Solution Investment Brief** with the problem, evidence, alternatives, recommendation, prototype where applicable, and proposed delivery approach. Include costs, expected returns, risks, dependencies, baseline measures, and success criteria.

1. The department leader confirms the solution meets the business need and selects **Submit for Implementation**. Submission does not authorize work.
2. The central team uses the **Opportunity Portfolio** to compare requests across departments, identify shared needs, set priorities, and allocate capacity. For now, this team alone authorizes implementation. It can also return a proposal for refinement.
3. After authorization, carry the brief and relevant approved knowledge into the appropriate delivery workflow. Departments track progress in Discovery without repeating intake or learning engineering tools.

## Learn from daily use

Give AI in delivered applications access to relevant, approved knowledge. Use day-to-day decisions, exceptions, corrections, and outcomes to identify gaps and propose updates.

For example, repeated corrections to a document check could reveal an exception that the original interviews missed. A process owner can verify the exception before other applications rely on it. A repeated workaround does not automatically become a business rule.

Keep the assessment current as practices change. Use verified updates to improve AI assistance, inform future solutions, and identify further opportunities.

## Measure success

Compare results after delivery with the team's starting point. Track time saved, operating costs, throughput, and quality measures such as errors and rework.

Report recovered staff hours separately from actual reductions in spending. Account for the cost of building and running the solution. Keep projected benefits separate from measured results.

Department leaders can ask how a solution performs. Show adoption, compare results with the original business case, and flag missed targets or new bottlenecks for follow-up.

Provide scheduled executive reports across Amergis. Summarize investment costs, realized savings, recovered capacity, operational improvements, and opportunities under consideration. Count shared benefits only once across departments.

## Architecture and ownership

Amergis will test the model internally before deciding whether to offer it to other organizations. Design the following capabilities so an organization can use them together or independently:

- **Apex Discovery** conducts interviews, coordinates research, and helps teams compare options and prepare investment briefs.
- **Apex Intelligence** manages knowledge, agents, and connections to enterprise systems. Authorized applications, including applications outside Apex, can request evidence and submit feedback through shared APIs.
- **Apex Delivery** supports design, implementation, and review. A team can also take an approved brief to its own delivery provider.

These boundaries do not require three separate deployments. A department can start discovery without a software project. Knowledge belongs to the organization and remains available when a project ends or an application or model changes.

### Separate evidence, observations, and approved guidance

Keep the source, owner, access scope, verification status, and effective dates of each claim. Connect people, roles, processes, systems, and rules over time. Preserve the distinction between a procedure in effect today and one that applied to an earlier decision.

Use structured records for approved rules. Combine keyword and semantic search with relationship history to find supporting evidence. Where records include case identifiers, activities, and timestamps, use process mining to identify repeated work and delays. Employees explain the reasons behind those patterns.

Applications request only the context that the application and the person using it may access. Apply the same restrictions to search results, summaries, citations, and agent memory. A connection to a source does not grant everyone access to its contents.

Use three levels of review:

- **Automatic:** Refresh approved source references, operational measures, and observed patterns. Mark unverified observations as such.
- **Process owner:** Review proposed changes to procedures, decision criteria, and business rules before applications use them as guidance.
- **Designated authority:** Require the appropriate reviewer for changes involving compliance, financial controls, legal obligations, or sensitive information.

For example, an agent may detect repeated overrides and propose an exception. The process owner can reject it or approve a new version. Applications can then retrieve the approved guidance without retraining a model.

### Isolate organizations and share only authorized knowledge

Treat each organization as a separate tenant from the start. Isolate its records, search indexes, agent memory, integrations, credentials, and usage accounting. Within an organization, grant access at the enterprise, department, shared process, or application level.

Keep three kinds of knowledge distinct:

- **Industry knowledge:** Reusable packages can contain interview guides, process patterns, benchmarks, and agent instructions. Start with healthcare staffing. Include only independently developed, public, licensed, or explicitly authorized material with rights for the intended use.
- **Organizational knowledge:** Each organization controls its policies, workflows, relationships, and exceptions. Its approved rules take precedence over industry examples.
- **Operational evidence:** Applications contribute authorized observations, corrections, and outcomes to their own organization. Do not transfer customer data or derived findings into shared packages by default.

### Select technology on evidence

Combine open-source components, managed Azure services, and proprietary Apex workflows where they make economic sense. Keep approved knowledge and its history portable across providers. Track model, storage, and operating costs by organization and initiative.

Evaluate PostgreSQL with pgvector for search, Graphiti for relationship history, and process mining tools such as PM4Py for event analysis. Compare connector and retrieval options against direct integrations. These are candidates, not selected dependencies.

Test retrieval accuracy, permission changes, isolation, reliability, and cost under representative workloads. Review commercial licensing, redistribution rights, support, migration costs, and three-to-five-year operating costs before selecting a component.

## Prove value before expanding

1. **Pilot at Amergis.** Choose a workflow with a named owner and measurable baseline. Compare the pilot with current practice. Report costs, recovered time, quality, adoption, and verified spending changes separately.
2. **Expand internally.** Test whether a second department can reuse approved knowledge and improve outcomes without duplicating costs or exposing restricted records.
3. **Evaluate external use.** Validate customer demand, tenant isolation, commercial rights, support costs, and pricing before offering a service. Treat external revenue as an opportunity, not a forecast.

## Boundaries

Discovery should keep Apex simple for business users and existing delivery teams. An improvement does not have to involve AI or a new application. Use AI where it improves the outcome.

This statement records product and architecture decisions. It does not authorize implementation, select vendors, or establish that Amergis has realized savings.
