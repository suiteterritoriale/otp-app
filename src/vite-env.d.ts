/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
/** Empty when the publisher has not set PRIVACY_POLICY_URL. */
declare const __PRIVACY_POLICY_URL__: string;
/** Empty when the publisher has not set LEGAL_NOTICE_URL. */
declare const __LEGAL_NOTICE_URL__: string;

// CSS exports without a .css extension, so vite/client does not cover them.
declare module "@gouvfr-lasuite/ui-components/style";
declare module "@gouvfr-lasuite/ui-components/fonts/marianne";
