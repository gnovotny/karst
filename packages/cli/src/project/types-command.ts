import { isProjectBoundaryDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { generateProjectTypes } from "@karst/project-service/project-type-generation";

export async function runTypesCli(args: readonly string[]): Promise<number> {
  if (args.length !== 0) {
    console.error("usage: karst types");
    return 2;
  }
  try {
    const output = await generateProjectTypes(process.cwd());
    console.log(`Generated ${output}`);
    return 0;
  } catch (error) {
    // Coded diagnostics keep their repair metadata; other failures reach the bin backstop.
    if (!isProjectBoundaryDiagnosticError(error)) throw error;
    console.error(
      `${error.message} [fault=${error.fault} repair=${error.repair.id} params=${JSON.stringify(error.repair.params)}]`,
    );
    return 1;
  }
}
