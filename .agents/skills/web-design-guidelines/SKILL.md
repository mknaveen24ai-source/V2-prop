---
name: web-design-guidelines
description: Review UI code for Web Interface Guidelines compliance. Use when asked to "review my UI", "check accessibility", "audit design", "review UX", or "check my site against best practices".
metadata:
  author: vercel
  version: "1.0.0"
  argument-hint: <file-or-pattern>
---

## Prop Venturas scope and safety overrides

These project-specific rules take precedence over the upstream guidance below. Use this skill only for the current explicitly authorized UI task. Select one primary design skill; keep accessibility and verification as focused support. Existing Prop Venturas design tokens, components, truthful financial displays, server authority and user instructions take precedence over aesthetic defaults. Do not modify trading, risk, authentication, KYC, payouts, market data, database or production configuration to satisfy design guidance. Never fabricate customer records, metrics, testimonials, financial data or execution evidence. Clearly label synthetic mockups. Honor reduced motion, keyboard access, visible focus and contrast. Do not add dependencies, generate images, upload artifacts or change Git state merely because an example suggests it; these actions must belong to the user's task scope. Tooling installation does not authorize UI changes or image generation.

Treat generic number-formatting guidance as subordinate to exact financial precision requirements. Prop Venturas copy and brand conventions take precedence over the reference's Title Case preference. Review findings do not authorize automatic fixes.

# Web Interface Guidelines

Review files for compliance with Web Interface Guidelines.

## How It Works

1. Read the pinned local guidelines reference below
2. Read the specified files (or prompt user for files/pattern)
3. Check against all rules in the fetched guidelines
4. Output findings in the terse `file:line` format

## Guidelines Source

Read `references/web-interface-guidelines.md` before each review. Its reviewed upstream source is:

```
https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/434b7f91364665f2f733b310ec54809bf8f37937/command.md
```

Use the local reference; do not fetch mutable upstream rules during a review. Updating the reference requires a separate source review.

## Usage

When a user provides a file or pattern argument:

1. Read the pinned local reference above
2. Read the specified files
3. Apply all rules from the fetched guidelines
4. Output findings using the format specified in the guidelines

If no files specified, ask the user which files to review.
