import { Icon as KitIcon, IconType } from "@gouvfr-lasuite/ui-components";
import type { ComponentProps } from "react";

/** The ui-kit icon, outlined by default like in the La Suite apps. */
export function Icon(props: ComponentProps<typeof KitIcon>) {
  return <KitIcon type={IconType.OUTLINED} {...props} />;
}
