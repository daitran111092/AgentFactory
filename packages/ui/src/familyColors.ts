/** Family palette keys (daemon FAMILY_PALETTE) -> CSS colors for the sidebar status dot.
 *  Every skin is dark (several themes exist); these light cool hues avoid the green/teal (running,
 *  skins map --green to teal-ish --ok), amber (waiting) and red (error) hue bands. */
export const FAMILY_COLORS: Record<string, string> = {
  sky: '#38BDF8',
  blue: '#60A5FA',
  indigo: '#818CF8',
  violet: '#A78BFA',
  purple: '#C084FC',
  fuchsia: '#E879F9',
  pink: '#F9A8D4',
};
