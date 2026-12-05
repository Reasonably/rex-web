import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { PageShell } from '../components/PageShell.tsx';
import { feedPath } from '../feedState.ts';

interface NotFoundPageProps {
  title?: string;
  description?: string;
}

/** Shown for an unknown route, an unknown artifact id, or an unknown version. */
export default function NotFoundPage({
  title = '페이지를 찾지 못했어요',
  description = '주소를 다시 확인해요.',
}: NotFoundPageProps) {
  return (
    <PageShell>
      <Center height="100%" padding={4}>
        <EmptyState
          headingLevel={1}
          title={title}
          description={description}
          actions={<Button label="아티팩트 목록으로" variant="primary" href={feedPath()} />}
        />
      </Center>
    </PageShell>
  );
}
