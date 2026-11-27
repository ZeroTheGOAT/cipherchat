import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';

/**
 * Generates a QR code completely client-side as a data URL — zero external
 * API calls, works offline on LAN/hotspot networks.
 */
export function QrCode({ value, size = 180 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!value) {
      setDataUrl(null);
      return;
    }
    void QRCode.toDataURL(value, { width: size, margin: 2, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <Center width={size} height={size}>
        <Spinner label="Generating QR code…" size="sm" />
      </Center>
    );
  }

  return (
    <img
      src={dataUrl}
      width={size}
      height={size}
      alt="QR code"
      style={{ borderRadius: 'var(--radius-md, 8px)', display: 'block' }}
    />
  );
}
