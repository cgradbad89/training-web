# Coding-Agent Prompt Standards

These portable standards guide prompts for coding agents. Apply current user instructions and the target repository's applicable `AGENTS.md`, `CLAUDE.md`, `PRD.md`, and approved architecture and decision records. Repository-specific policies and approved product requirements remain authoritative within their scope. Do not import one application's domain rules, tools, workflows, or design gates into another.

## Execution recommendations

Include a short execution brief in every coding-agent prompt. Recommend an execution environment, an available model and a reasoning-effort setting suited to the task's complexity, uncertainty and risk. Specify whether to start a new session or continue an existing one and identify any context the agent needs. State the work classification, permitted operations, environment boundaries and applicable execution limitations, including whether production access is allowed and whether that access permits reads or writes. Distinguish a recommended setup from granted authority.

## References and evidence

Before drafting, inspect the applicable instructions, product and architecture documents, current repository state, and relevant source, configuration, and tests. Confirm referenced paths and commands; state when a requested reference is unavailable. Distinguish an approved requirement from current implementation and report conflicts instead of silently changing the requirement. Do not invent approvals, signatures, baseline counts, or operational facts.

## Work classification and scope

Label each prompt with the applicable work type: **Discovery** (investigation), **Design** (proposed or approved solution and experience), **Implementation** (change), **Validation** (verification), **Documentation** (document changes), or **Data Operations** (data inspection or mutation). A task may use more than one type; make each phase's permissions clear.

State the desired outcome, relevant context, in-scope and out-of-scope work, dependencies, constraints, and expected artifacts. Reference verified repository-root paths where known; direct the agent to discover unknown paths instead of inventing them. Use numbered phases with observable deliverables. Scale detail to the task, and split work only where doing so improves review or respects a required decision.

## Requirements and contracts

Include the task-relevant approved product requirements, domain invariants, acceptance criteria, and source references. Define important inputs and outputs, state transitions, validation and error handling, units, time zones, ordering, compatibility, and boundary cases as applicable. Cite existing interfaces and signatures when verified; specify new public contracts when agreed, or direct the agent to investigate and propose them when unresolved. Never present a proposed contract as approved.

For user-facing changes, identify the approved designs and existing components or tokens when applicable. Specify responsive, accessibility, loading, empty, error, and interaction states relevant to the task. Follow the repository's actual design approval requirements; no particular design tool is mandatory unless the project or owner requires it.

## Security, data integrity, and operations

State relevant trust boundaries, authentication and authorization, secret handling, ownership, privacy, and least-privilege expectations. For data changes, specify affected stores and paths, schema and compatibility, provenance, idempotency, conflict handling, rollback or recovery, and required verification as applicable. Specify the target environment and distinguish read-only inspection from writes. Follow the repository's rules for infrastructure, production data, security rules, indexes, migrations, and third-party services; request authorization where required. Do not expose credentials or private data.

## Verification and acceptance

Define observable acceptance criteria and relevant behavior-based tests, including failure and regression cases when material. Use the repository's current commands and required gates; validate examples or totals rather than copying stale numbers. For visual work, include appropriate visual and accessibility checks. For data operations, define reconciliation and integrity checks. State any permitted exceptions explicitly and report unrun, failed, or skipped checks accurately.

## Workflow and documentation

Follow the target repository's current branch, review, commit, delivery, and deployment policies; respect protected branches and do not assume direct pushes are permitted. Inspect working state before edits, preserve unrelated work, and stage only intended changes when staging is authorized. Do not commit, push, deploy, alter infrastructure, or mutate data beyond the task's authorization. Update applicable product, architecture, operations, and decision documentation when the change warrants it, following repository policy; preserve relevant historical decisions and clearly label superseded material.

## Status and final reporting

Use precise evidence-based status: **proposed** describes an unapproved idea; **approved** a recorded decision; **implemented** code or configuration exists; **tested** identified checks passed in a stated environment; **deployed** a specified revision was released; **production-verified** the stated production behavior was directly checked. One status does not imply the next.

Require a final report proportionate to the work: files inspected, created and modified; substantive changes and evidence; verification commands and results; current delivery state and revision when verified; external or data operations performed; implementation defects found separately from documentation corrections; uncertainties, failures, deferred work, and decisions needing an owner. Never report a test, approval, deployment, or production result that was not verified.
