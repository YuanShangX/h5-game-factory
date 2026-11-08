import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import type { AgentTask } from "./runtime.js";

export async function buildPrompt(task: AgentTask, interactiveInput?: string) {
  const skillFile = path.join(config.skillsRoot, "h5-mobile-game-production", "SKILL.md");
  const global = await readFile(config.globalPromptPath, "utf8").catch(() => "");
  const skill = await readFile(skillFile, "utf8").catch(() => "");
  const imageSkillFile = path.join(config.skillsRoot, "skills-image2", ".agents", "skills", "gpt-image-2", "SKILL.md");
  const imageSkill = task.stage === "plan" || task.stage === "assets" ? await readFile(imageSkillFile, "utf8").catch(() => "") : "";
  const sourceAudit = path.join(config.skillsRoot, "h5-package-audit-workflow", "SKILL.md");
  const audit = await readFile(sourceAudit, "utf8").catch(() => "");
  const ruleFiles = [
    path.join(config.skillsRoot, "h5-mobile-game-production", "references", "platform", "打包审核.md"),
    path.join(config.skillsRoot, "h5-mobile-game-production", "references", "platform", "开发者必读.md"),
  ];
  const rules = await Promise.all(ruleFiles.map((file) => readFile(file, "utf8").catch(() => "")));
  const stageDescription = interactiveInput !== undefined
    ? `Interactive continuation of the existing game session. First inspect the current workspace and preserve its working implementation, existing assets, reports, and audit evidence. Follow every original skill and global prompt rule below. Do only the user-requested changes. Do not claim build or review success unless the platform runs and records those checks. User request:\n${interactiveInput}`
    : task.stage === "assets"
    ? task.assetProvider === "skills-image2"
      ? `The platform selected skills-image2. Follow the original GPT Image 2 Skill's prompt template and image-generation requirements. The platform executes the Skill's official scripts in strict Mode A using the API URL, key, and model from server settings; do not use CCSwitch, any ambient gateway configuration, Codex image tools, another API, or a fallback. Produce complete rendered prompts in the asset plan. The platform saves final image files and provenance manifest; do not claim an image was generated until that manifest exists. Requests: ${JSON.stringify(task.assetRequests ?? [])}.`
      : `The platform selected Codex ImageGen. Generate the requested bitmap game assets using the built-in image_gen tool available in the local Codex CLI. Follow the original GPT Image 2 Skill's prompt template and image-generation requirements, while honoring this platform's explicit provider selection. Do not use separately configured image APIs, API keys, placeholder SVG/Canvas/Python drawing, or pretend images were generated. If the image_gen tool is unavailable, fail explicitly. Copy final generated files into this game workspace assets/ folder. Requests: ${JSON.stringify(task.assetRequests ?? [])}. Write reports/asset-generation.json with {"provider":"cli-imagegen","assets":[{"id":"same request id","prompt":"same request prompt","path":"assets/name.png","tool":"image_gen","sourcePath":"original generated image path"}]}. Preserve previous manifest entries and unrelated assets. Never leave project assets only in the CLI temporary/generated-image directory.`
    : task.stage === "plan"
    ? `First complete the skill's concept/feasibility and art planning gates. Read the GPT Image 2 Skill and its references/prompt-writing.md, then select and apply only the relevant prompt template(s) to create fully rendered image prompts. Write DESIGN.md with game systems, five or more meaningful levels/milestones, and reports/agent-plan.json with an assetRequests array of {id,prompt} values. The selected image provider is ${task.assetProvider ?? "codex-imagegen"}; keep the prompts provider-neutral and do not generate images during planning. Do not write the production implementation yet. The platform has already completed the creative-allocation gate.`
    : task.stage === "repair"
      ? `Repair the listed audit failures only. Preserve gameplay, visuals, audio, and functioning behavior. Failure evidence:\n${task.failureContext ?? "No details supplied."}`
      : "Implement a complete, polished, playable portrait H5 game with all package files, source, local assets, deterministic test hooks, and necessary reports. Follow every supplied skill rule and run applicable QA scripts.";
  return [
    "You are the isolated agent for exactly one game workspace. Only create or change files inside that workspace. You may read the project's original reference files under the exact source paths listed below. Never claim a check passed unless you ran it and saved its report.",
    `Game ID: ${task.ideaId}\nCreative idea: ${task.idea}\nFixed style_index: ${task.styleIndex} (calculated once by the platform; do not recalculate).`,
    "The platform already applied the original allocator rule and reserved this idea. Do not run the legacy allocator a second time or change the source CSV.",
    `Stage: ${task.stage}\n${stageDescription}`,
    "Global game development prompt:\n" + global,
    "H5 mobile game production skill (preserve all requirements):\n" + skill,
    "Package audit skill (review is a separate platform batch stage; development must prepare evidence, not mark the whole batch approved):\n" + audit,
    imageSkill ? "Original GPT Image 2 Skill (retained source; follow its relevant prompt and asset rules):\n" + imageSkill : "",
    "Official project rule files:\n" + rules.join("\n\n"),
    `Read-only rule references are available at ${config.skillsRoot}. Before implementation, read all markdown files in h5-mobile-game-production/checklists/, h5-mobile-game-production/references/workflow/, h5-mobile-game-production/references/platform/, and the skill's VALIDATION.md, USAGE_FOR_OTHER_AGENTS.md, and references/SOURCE_NOTES.md. Also read all markdown files in h5-package-audit-workflow/references/ and official-docs/reference_source/. Use templates/examples only as references; do not copy their game content into this game.`,
  ].join("\n\n");
}

