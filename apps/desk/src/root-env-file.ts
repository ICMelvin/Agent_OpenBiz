export function updateEnvAssignments(
  contents: string,
  values: Record<string, string>,
  confirmOverwrite: boolean,
): string {
  const trailingNewline = contents.endsWith("\n");
  const lines = contents.split(/\r?\n/);
  if (trailingNewline) lines.pop();

  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
      throw new Error("Environment variable name is invalid.");
    }
    if (/[\r\n\0]/.test(value)) {
      throw new Error(`${name} contains invalid line characters.`);
    }

    const assignmentPattern = new RegExp(`^\\s*${name}\\s*=`);
    const matches = lines.flatMap((line, index) =>
      assignmentPattern.test(line) ? [index] : [],
    );
    if (matches.length > 1) {
      throw new Error(`${name} is defined more than once in the root environment file.`);
    }

    const index = matches[0];
    if (index === undefined) {
      lines.push(`${name}=${value}`);
      continue;
    }

    const separator = lines[index]?.indexOf("=") ?? -1;
    const currentValue = separator >= 0 ? lines[index]?.slice(separator + 1).trim() : "";
    if (currentValue && !confirmOverwrite) {
      throw new Error(`${name} already has a value; pass --confirm to overwrite it.`);
    }
    lines[index] = `${name}=${value}`;
  }

  return `${lines.join("\n")}${trailingNewline ? "\n" : ""}`;
}
