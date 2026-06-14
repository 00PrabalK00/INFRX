export interface ParsedArgs {
  positional: string[];
  options: Record<string, string | boolean>;
}

export function parseArguments(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]!;
    if (!value.startsWith("--")) {
      positional.push(value);
      continue;
    }
    const [rawName, inline] = value.slice(2).split("=", 2);
    const name = rawName!.replaceAll("-", "_");
    if (inline !== undefined) {
      options[name] = inline;
    } else if (argv[index + 1] && !argv[index + 1]!.startsWith("--")) {
      options[name] = argv[index + 1]!;
      index += 1;
    } else {
      options[name] = true;
    }
  }
  return { positional, options };
}
