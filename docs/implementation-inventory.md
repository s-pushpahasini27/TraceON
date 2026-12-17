# TraceON implementation inventory

The comparison uses TraceON commit `afa4abd` and the supplied source archive. The SHA-256 of the archive is `942c9d8ac2d01cafba8cecde43ef1dc0ccf59a1fbc23bdbe29bfe1dd178849ea`.

The table covers tracked files under each component's `src/` directory, excluding filenames containing `.test.`. Paths were matched directly or by their previous product name. Matching files have the same contents after normalizing line endings and product names. Changed files can still contain substantial inherited code. An unmatched path establishes only that the file was absent at that location in the archive.

| Component at the baseline | Matching | Changed | Unmatched |
| --- | ---: | ---: | ---: |
| Desktop application | 237 | 63 | 5 |
| Browser recorder | 13 | 0 | 0 |
| Node recorder | 28 | 0 | 0 |
| Python recorder | 6 | 2 | 0 |
| Event correlator | 9 | 0 | 0 |
| Agent adapters | 4 | 2 | 0 |
| MCP server | 6 | 0 | 0 |
| Redaction | 1 | 0 | 0 |
| Project scanner | 0 | 1 | 0 |
| Schema | 0 | 1 | 2 |
| Trace analysis | 0 | 0 | 3 |

The main TraceON additions are [trace analysis and selection](../packages/trace-analysis/src/), [approval and Gemini integration](../apps/desktop/src/main/private-ai.ts), [isolated repair](../apps/desktop/src/main/isolated-fix.ts), the [web bridge](../apps/desktop/src/main/traceon.ts), and [backend key loading](../apps/desktop/src/main/traceon-key.ts). The fifth unmatched desktop file is a TypeScript declaration. The existing [license notice](licenses/tracing-foundation.txt) covers the upstream tracing foundation.

## First replacement

The new [timeline builder](../packages/correlator/src/tree.ts) implements the existing action-view contract. It indexes the latest update per span within the selected trace. Removing childless spans from a working set identifies cycles without repeatedly walking the same ancestors. The builder then processes parents before their children and redirects descendants of duplicate database spans to the retained operation. A separate pass computes duration and outcome. The summary reuses the flags already calculated for the timeline.

The [regression cases](../packages/correlator/test/timeline.test.ts) check trace isolation, cyclic links, separate database operations and the parent links exported to AI analysis. The recorder implementations, source resolution, flags, formatting, comparison logic and most summary logic still come from the upstream foundation.
