import { useState } from 'react';
import type { Anchor } from '@artifact-server/shared';
import { Blockquote } from '@astryxdesign/core/Blockquote';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { VStack } from '@astryxdesign/core/VStack';
import { PinIcon } from '../icons.tsx';
import { anchorQuote, anchorSummary } from './anchorText.ts';

/** Where the pin points: a short line, and the quoted text when the anchor has one. */
export function AnchorInfo({ anchor }: { anchor: Anchor | null }) {
  const quote = anchorQuote(anchor);
  return (
    <VStack gap={1.5}>
      <HStack gap={1.5} vAlign="center">
        {anchor !== null ? <Icon icon={PinIcon} size="sm" color="secondary" /> : null}
        <Text type="supporting" color="secondary">
          {anchorSummary(anchor)}
        </Text>
      </HStack>
      {quote !== null ? (
        <Blockquote>
          <Text type="supporting" color="secondary" maxLines={3} hasTruncateTooltip={false}>
            {quote}
          </Text>
        </Blockquote>
      ) : null}
    </VStack>
  );
}

interface ComposerProps {
  anchor: Anchor | null;
  onSubmit: (body: string) => Promise<void>;
  onCancel: () => void;
}

/** Form for a new root comment. */
export function Composer({ anchor, onSubmit, onCancel }: ComposerProps) {
  const [body, setBody] = useState('');
  const text = body.trim();

  return (
    <VStack gap={3}>
      <AnchorInfo anchor={anchor} />
      <TextArea
        label="댓글"
        isLabelHidden
        value={body}
        onChange={setBody}
        placeholder={anchor === null ? '아티팩트 전체에 대한 댓글을 남겨요' : '이 위치에 대한 댓글을 남겨요'}
        rows={3}
        hasAutoFocus
        width="100%"
      />
      <HStack gap={2} hAlign="end">
        <Button label="취소" variant="ghost" onClick={onCancel} />
        <Button
          label="댓글 남기기"
          variant="primary"
          isDisabled={text === ''}
          clickAction={() => onSubmit(text)}
        />
      </HStack>
    </VStack>
  );
}

interface ReplyBoxProps {
  /** Resolves to true when the reply was saved. */
  onSubmit: (body: string) => Promise<boolean>;
  isResolved: boolean;
}

/** Reply field of a thread. */
export function ReplyBox({ onSubmit, isResolved }: ReplyBoxProps) {
  const [body, setBody] = useState('');
  const text = body.trim();

  return (
    <HStack gap={2} vAlign="end">
      <StackItem size="fill">
        <TextArea
          label="답글"
          isLabelHidden
          value={body}
          onChange={setBody}
          placeholder={isResolved ? '답글을 남기면 댓글이 다시 열려요' : '답글을 남겨요'}
          rows={2}
          width="100%"
        />
      </StackItem>
      <Button
        label="답글 남기기"
        variant="primary"
        isDisabled={text === ''}
        clickAction={async () => {
          if (await onSubmit(text)) setBody('');
        }}
      />
    </HStack>
  );
}
