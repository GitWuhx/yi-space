import { Puzzle } from 'lucide-react';

const logos: Record<string, string> = {
  'qq-mail': new URL('./qq-mail.ico', import.meta.url).href,
  tmeet: new URL('./tencent-meeting.ico', import.meta.url).href,
  'tencent-docs': new URL('./tencent-docs.ico', import.meta.url).href,
};

export function PluginLogo({ id, size = 32 }: { id: string; size?: number }) {
  return logos[id] ? (
    <img className="plugin-logo" src={logos[id]} width={size} height={size} alt="" />
  ) : (
    <Puzzle className="plugin-logo" size={size} aria-hidden="true" />
  );
}
