import type { AnchorHTMLAttributes, Ref } from 'react';
import { Link as RouterLink } from 'react-router-dom';

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { ref?: Ref<HTMLAnchorElement> };

/**
 * Link element for every Astryx link (through LinkProvider).
 * App paths use the router. A link with a target or a download flag stays a plain anchor,
 * so `target="_self"` forces a full page load. The feed needs that for kind html:
 * the server answers /a/:id with a redirect to the content origin.
 */
export function AppLink({ href, ...rest }: Props) {
  const isAppPath =
    href !== undefined &&
    href.startsWith('/') &&
    !href.startsWith('//') &&
    rest.target === undefined &&
    rest.download === undefined;
  if (isAppPath) return <RouterLink to={href} {...rest} />;
  return <a href={href} {...rest} />;
}
