export const fill = (text: string, values: Record<string, unknown>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", () => String(v)), text);
