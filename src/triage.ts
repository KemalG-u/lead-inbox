export type Inquiry = { name: string; email: string; message: string };
export type Assessment = { score: number; reason: string; draft: string };
export type Triage = (input: Inquiry) => Promise<Assessment>;

export function classify({ name, message }: Inquiry): Assessment {
  const projects = [
    [/\b(shop|store|e-?commerce|shopify)\b/i, "online store", "How many products will be available at launch?"],
    [/\b(portfolio|case studies)\b/i, "portfolio", "Which projects would you like to feature first?"],
    [/\blanding page\b/i, "landing page", "What would you like visitors to do when they land on the page?"],
    [/\b(website|web site|site|redesign)\b/i, "website", "Which pages are essential for the first release?"],
    [/\b(branding|logo|brand identity)\b/i, "brand identity", "Where will you use the new identity first?"],
  ] as const;
  const project = projects.find(([pattern]) => pattern.test(message));
  const budget = /(?:[$€£₺]\s*\d|\b\d[\d,.]*\s*(?:k|usd|eur|gbp|try|dollars)\b)/i.test(message);
  const deadline = /\b(?:deadline|urgent|asap|this (?:week|month)|next (?:week|month)|\d+ (?:days?|weeks?|months?)|(?:by|in|before) (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*)\b/i.test(message);
  const meeting = /\b(call|meet|meeting|demo|consultation)\b/i.test(message);

  const signals: string[] = [];
  if (project) signals.push(`${project[1]} brief`);
  if (budget) signals.push("budget provided");
  if (deadline) signals.push("timeline specified");
  if (meeting) signals.push("meeting requested");
  const score = 20 + (project ? 25 : 0) + (budget ? 20 : 0) + (deadline ? 20 : 0) + (meeting ? 10 : 0);
  const summary = signals.join(", ") || "general inquiry without a project brief";
  const subject = project ? `the plans for your ${project[1]}` : "your inquiry";
  const question = project?.[2] ?? "What would you like to achieve with the project?";
  const next = meeting
    ? "Could you share a couple of times that work for a short call?"
    : deadline ? "I can then check our availability against your timeline." : "Do you have a target launch date in mind?";
  return {
    score,
    reason: summary.charAt(0).toUpperCase() + summary.slice(1) + ".",
    draft: `Hi ${name.split(/\s+/)[0]},\n\nThanks for sharing ${subject}. ${question}\n\n${next}`,
  };
}

export const offlineTriage: Triage = async (input) => classify(input);
