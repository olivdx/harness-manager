import type { ToolDef } from "./types.js";
import { featureTools } from "./feature-tools.js";
import { knowledgeTools } from "./knowledge-tools.js";
import { repoTools } from "./repo-tools.js";
import { secretTools } from "./secret-tools.js";
import { skillTools } from "./skill-tools.js";

export const ALL_TOOLS: ToolDef[] = [...repoTools, ...featureTools, ...knowledgeTools, ...skillTools, ...secretTools];
