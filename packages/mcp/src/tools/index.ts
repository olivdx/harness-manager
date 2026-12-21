import type { ToolDef } from "./types.js";
import { featureTools } from "./feature-tools.js";
import { knowledgeTools } from "./knowledge-tools.js";
import { repoTools } from "./repo-tools.js";

export const ALL_TOOLS: ToolDef[] = [...repoTools, ...featureTools, ...knowledgeTools];
