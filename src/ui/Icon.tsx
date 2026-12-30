import { Image } from "nsh";
import { icons, type IconName } from "./icons";

export type { IconName };

export function Icon(props: {
  name: IconName;
  size?: "sm" | "md" | "lg" | "xl";
  tint?: string;
  class?: string;
}) {
  const sizeClass = () => {
    switch (props.size ?? "md") {
      case "sm":
        return "size-3.5";
      case "lg":
        return "size-5";
      case "xl":
        return "size-6";
      default:
        return "size-4";
    }
  };
  return (
    <Image
      src={icons[props.name]}
      class={`object-contain ${sizeClass()} ${props.tint ?? "tint-foreground"} ${props.class ?? ""}`}
    />
  );
}
