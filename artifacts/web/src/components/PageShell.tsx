import type { ReactNode } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { VStack } from '@astryxdesign/core/VStack';

// index.html sets viewport-fit=cover, so the page reaches under the status bar and the notch.
// AppShell insets only its own nav bars. These pages have none, so the inset goes here.
const SAFE_AREA = {
  paddingTop: 'env(safe-area-inset-top)',
  paddingLeft: 'env(safe-area-inset-left)',
  paddingRight: 'env(safe-area-inset-right)',
} as const;

/** Root frame of every app page: fills the screen and keeps the content inside the safe area. */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <AppShell>
      <VStack height="100%" style={SAFE_AREA}>
        {children}
      </VStack>
    </AppShell>
  );
}
