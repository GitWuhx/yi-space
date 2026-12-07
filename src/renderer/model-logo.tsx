import { useState } from 'react';
import { Layers } from 'lucide-react';

export function ModelLogo({ url, size = 20 }: { url?: string; size?: number }) {
  const [failed, setFailed] = useState<string>();
  return url && url !== failed ? (
    <img className="model-logo" src={url} alt="" referrerPolicy="no-referrer" width={size} height={size}
      onError={() => setFailed(url)} />
  ) : <Layers size={size} aria-hidden="true" />;
}
