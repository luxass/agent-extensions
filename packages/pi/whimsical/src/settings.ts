export function whimsicalSettings(settings: unknown) {
  const options =
    settings && typeof settings === "object" && "whimsical" in settings
      ? settings.whimsical
      : undefined;
  const values = (options && typeof options === "object" ? options : {}) as Record<string, unknown>;

  return {
    stories: values.stories !== false,
    starWars: values.starWars !== false,
  };
}

export type WhimsicalSettings = ReturnType<typeof whimsicalSettings>;
