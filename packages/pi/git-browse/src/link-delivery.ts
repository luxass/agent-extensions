interface LinkDestination {
  env: NodeJS.ProcessEnv;
  open: (url: string) => Promise<boolean>;
  copy: (url: string) => Promise<void>;
}

export async function deliverBrowseLink(
  plan: { url: string; copy: boolean },
  destination: LinkDestination,
) {
  const { SSH_CONNECTION, SSH_CLIENT, SSH_TTY, MOSH_IP, MOSH_CONNECTION } = destination.env;
  const remote = SSH_CONNECTION || SSH_CLIENT || SSH_TTY || MOSH_IP || MOSH_CONNECTION;
  if (!plan.copy && !remote && (await destination.open(plan.url).catch(() => false))) {
    return { message: `Opened: ${plan.url}`, failed: false };
  }
  try {
    await destination.copy(plan.url);
    return { message: `Copied: ${plan.url}`, failed: false };
  } catch {
    return { message: `Could not copy the link. Copy it manually: ${plan.url}`, failed: true };
  }
}
