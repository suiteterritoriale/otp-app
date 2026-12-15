/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

// CSS exports without a .css extension, so vite/client does not cover them.
declare module "@gouvfr-lasuite/ui-components/style";
declare module "@gouvfr-lasuite/ui-components/fonts/marianne";
