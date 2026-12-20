export function whimsicalSettings(settings: unknown) {
  const options =
    settings && typeof settings === "object" && "whimsical" in settings
      ? settings.whimsical
      : undefined;
  const values = (options && typeof options === "object" ? options : {}) as Record<string, unknown>;

  return {
    holidays: values.holidays !== false,
    christmas: values.holidays !== false && values.christmas === true,
    timeOfDay: values.timeOfDay !== false,
    context: values.context !== false,
    milestones: values.milestones !== false,
    events: values.events !== false,
    stories: values.stories !== false,
    starWars: values.starWars !== false,
  };
}

export type WhimsicalSettings = ReturnType<typeof whimsicalSettings>;
