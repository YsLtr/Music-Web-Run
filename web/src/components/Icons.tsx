interface IconProps {
  size?: number;
  className?: string;
}

export function PlayIcon({ size = 22, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8.2 5.35c0-.9.98-1.45 1.75-.98l9 5.66a1.15 1.15 0 0 1 0 1.95l-9 5.66a1.15 1.15 0 0 1-1.75-.98V5.35Z" fill="currentColor" />
    </svg>
  );
}

export function PauseIcon({ size = 22, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6.4" y="4.8" width="3.8" height="14.4" rx="1.3" fill="currentColor" />
      <rect x="13.8" y="4.8" width="3.8" height="14.4" rx="1.3" fill="currentColor" />
    </svg>
  );
}

export function PreviousIcon({ size = 17, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4.7" y="5.1" width="2.5" height="13.8" rx="1.1" fill="currentColor" />
      <path d="M18.1 6.2c0-.9-1-1.5-1.8-.95l-7.5 5.1a1.15 1.15 0 0 0 0 1.9l7.5 5.1c.78.53 1.8-.02 1.8-.94V6.2Z" fill="currentColor" />
    </svg>
  );
}

export function NextIcon({ size = 17, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="16.8" y="5.1" width="2.5" height="13.8" rx="1.1" fill="currentColor" />
      <path d="M5.9 6.2c0-.9 1-1.5 1.8-.95l7.5 5.1a1.15 1.15 0 0 1 0 1.9l-7.5 5.1c-.78.53-1.8-.02-1.8-.94V6.2Z" fill="currentColor" />
    </svg>
  );
}

export function SearchIcon({ size = 17, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="10.8" cy="10.8" r="6.3" stroke="currentColor" strokeWidth="1.7" />
      <path d="m15.5 15.5 4.1 4.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m9.2 5.4 6.6 6.6-6.6 6.6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SparkIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.4c.6 4.9 3.7 7.9 8.6 8.6-4.9.6-8 3.7-8.6 8.6-.6-4.9-3.7-8-8.6-8.6 4.9-.7 8-3.7 8.6-8.6Z" fill="currentColor" />
    </svg>
  );
}

export function MusicNoteIcon({ size = 20, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M9.2 17.2V6.8l9-2v9.3" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <ellipse cx="6.8" cy="17.7" rx="2.7" ry="2.1" fill="currentColor" />
      <ellipse cx="15.8" cy="14.5" rx="2.7" ry="2.1" fill="currentColor" />
    </svg>
  );
}

export function QueueIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="4.7" cy="6.6" r="1.35" fill="currentColor" />
      <circle cx="4.7" cy="12" r="1.35" fill="currentColor" />
      <circle cx="4.7" cy="17.4" r="1.35" fill="currentColor" />
      <path
        d="M9.2 6.6h10.4M9.2 12h10.4M9.2 17.4h10.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function DragHandleIcon({ size = 18, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="9.2" cy="6.4" r="1.45" fill="currentColor" />
      <circle cx="14.8" cy="6.4" r="1.45" fill="currentColor" />
      <circle cx="9.2" cy="12" r="1.45" fill="currentColor" />
      <circle cx="14.8" cy="12" r="1.45" fill="currentColor" />
      <circle cx="9.2" cy="17.6" r="1.45" fill="currentColor" />
      <circle cx="14.8" cy="17.6" r="1.45" fill="currentColor" />
    </svg>
  );
}

export function ArrowSwitchIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.22 14.78a.75.75 0 0 0 1.06-1.06L4.56 12h8.69a.75.75 0 0 0 0-1.5H4.56l1.72-1.72a.75.75 0 0 0-1.06-1.06l-3 3a.75.75 0 0 0 0 1.06l3 3Zm5.56-6.5a.75.75 0 1 1-1.06-1.06l1.72-1.72H2.75a.75.75 0 0 1 0-1.5h8.69L9.72 2.28a.75.75 0 0 1 1.06-1.06l3 3a.75.75 0 0 1 0 1.06l-3 3Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function ArrowSwitchUpIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.22 14.78a.75.75 0 0 0 1.06-1.06L4.56 12h8.69a.75.75 0 0 0 0-1.5H4.56l1.72-1.72a.75.75 0 0 0-1.06-1.06l-3 3a.75.75 0 0 0 0 1.06l3 3Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function ArrowSwitchDownIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M10.78 8.28a.75.75 0 1 1-1.06-1.06l1.72-1.72H2.75a.75.75 0 0 1 0-1.5h8.69L9.72 2.28a.75.75 0 0 1 1.06-1.06l3 3a.75.75 0 0 1 0 1.06l-3 3Z"
        fill="currentColor"
      />
    </svg>
  );
}
