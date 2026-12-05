import type { ComponentProps, ReactNode } from 'react';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';

interface ReadingColumnProps {
  gap?: ComponentProps<typeof VStack>['gap'];
  children: ReactNode;
}

/** Centered column, at most 640 px wide, for screens that read like a short document. */
export function ReadingColumn({ gap = 4, children }: ReadingColumnProps) {
  return (
    <HStack hAlign="center">
      <VStack gap={gap} padding={4} width="100%" maxWidth={640}>
        {children}
      </VStack>
    </HStack>
  );
}
