export function formText(values: FormData, name: string, fallback = ""): string {
  const value = values.get(name);
  return typeof value === "string" ? value : fallback;
}
