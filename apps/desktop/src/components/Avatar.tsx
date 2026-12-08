import type { Bot } from "@yourcode/protocol";

const IDENTITY = ["#8b7cf6", "#e8845a", "#3ddc97", "#4cc2ff", "#f5b759", "#ff7ab8", "#7ce7a3", "#b7a6ff"];

export function identityColor(bot: Bot | undefined): string {
  if (!bot) return IDENTITY[0];
  return IDENTITY[(Math.max(1, bot.color) - 1) % IDENTITY.length];
}

export function Avatar({
  bot,
  size = 36,
  status,
}: {
  bot: Bot | undefined;
  size?: number;
  status?: "online" | "working" | "idle";
}) {
  const color = identityColor(bot);
  return (
    <div
      className="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.32,
        background: `linear-gradient(150deg, ${color}33, ${color}14)`,
        borderColor: `${color}55`,
        fontSize: size * 0.46,
      }}
    >
      <span className="avatar-emoji">{bot?.emoji ?? "◆"}</span>
      {status && <span className={`presence ${status}`} />}
    </div>
  );
}
