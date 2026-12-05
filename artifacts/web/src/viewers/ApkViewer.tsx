import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Icon } from '@astryxdesign/core/Icon';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { ReadingColumn } from '../components/ReadingColumn.tsx';
import { contentUrl, fileName, formatBytes } from '../format.ts';
import { DownloadIcon } from '../icons.tsx';
import type { ViewerProps } from './types.ts';

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

/** APK details, a download button, and a QR code of the download URL. */
export default function ApkViewer({ artifact }: ViewerProps) {
  const version = artifact.versions.find((item) => item.number === artifact.version) ?? artifact.latest;
  const entry = version.entry;
  const file = artifact.files.find((item) => item.path === entry);
  const size = file?.size ?? version.totalSize;
  const downloadUrl = contentUrl(artifact, entry, { download: true });
  const apk = version.apk;

  const [qr, setQr] = useState<{ url: string; image: string } | null>(null);
  useEffect(() => {
    let isCurrent = true;
    QRCode.toDataURL(downloadUrl, { margin: 2, width: 480, errorCorrectionLevel: 'M' })
      .then((image) => {
        if (isCurrent) setQr({ url: downloadUrl, image });
      })
      .catch(() => {
        if (isCurrent) setQr(null);
      });
    return () => {
      isCurrent = false;
    };
  }, [downloadUrl]);

  const rows: Array<[string, string | undefined]> = [
    ['패키지 이름', apk?.packageName],
    ['버전 이름', apk?.versionName],
    ['버전 코드', apk?.versionCode],
    ['최소 SDK', apk?.minSdk],
    ['대상 SDK', apk?.targetSdk],
    ['크기', formatBytes(size)],
    ['파일', fileName(entry)],
  ];

  return (
    <ReadingColumn gap={4}>
      <VStack gap={1}>
        <Heading level={2}>{apk?.label ?? artifact.title}</Heading>
        {artifact.description ? <Text color="secondary">{artifact.description}</Text> : null}
      </VStack>

      {apk === null ? (
        <Banner
          status="info"
          title="APK 정보를 읽지 못했어요"
          description="파일은 그대로 내려받을 수 있어요."
        />
      ) : null}

      <MetadataList label={{ position: 'start', width: 112 }}>
        {rows.map(([label, value]) =>
          value ? (
            <MetadataListItem key={label} label={label}>
              <Text wordBreak="break-all">{value}</Text>
            </MetadataListItem>
          ) : null,
        )}
      </MetadataList>

      <Button
        label="APK 내려받기"
        variant="primary"
        size="lg"
        icon={<Icon icon={DownloadIcon} />}
        href={downloadUrl}
        target="_self"
      />

      <Card padding={4}>
        <VStack gap={3} hAlign="center">
          {qr !== null && qr.url === downloadUrl ? (
            <img
              src={qr.image}
              alt="APK 내려받기 주소의 QR 코드"
              width={240}
              height={240}
              style={{ borderRadius: 'var(--radius-element)', maxWidth: '100%', height: 'auto' }}
            />
          ) : null}
          <Text type="supporting" color="secondary" justify="center">
            다른 기기의 카메라로 QR 코드를 비추면 내려받기 주소가 열려요.
          </Text>
          {isLoopback(downloadUrl) ? (
            <Text type="supporting" color="secondary" justify="center">
              지금 주소는 이 Mac 안에서만 열려요. 휴대폰에서 받으려면 tailnet 주소로 이 화면을 열어요.
            </Text>
          ) : null}
        </VStack>
      </Card>
    </ReadingColumn>
  );
}
