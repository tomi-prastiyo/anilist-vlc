interface AniListIconProps {
  size?: number;
}

export function AniListIcon({ size = 20 }: AniListIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M6.36 4.1 1 19.9h3.4l.95-3.04h4.7l.94 3.04h3.44L9.1 4.1H6.36Zm.33 9.73 1.4-4.63 1.4 4.63H6.7ZM15.2 4.1v15.8H23v-3h-4.64V4.1h-3.16Z" />
    </svg>
  );
}
