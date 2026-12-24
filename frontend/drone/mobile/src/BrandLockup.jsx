import React from "react";
import { Text, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

// Onesa product lockup (owner standard 2026-12-11): the Drone mark, "onesa",
// then a small "drone" on the same baseline. The parts are hidden from
// assistive technology so the lockup is announced once, as "Onesa Drone".
export default function BrandLockup({ colors, size = 26 }) {
  // colors.brandSoft is a soft tint of the brand accent that passes AA on the canvas.
  return (
    <View accessible accessibilityRole="image" accessibilityLabel="Onesa Drone"
      style={{ flexDirection: "row", alignItems: "center", gap: size * 0.28 }}>
      <Svg width={size * 0.72} height={size * 0.72} viewBox="0 0 64 64"
        accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Rect width="64" height="64" rx="14" fill="#146E63" />
        <Path d="M32 12 38 26 52 32 38 38 32 52 26 38 12 32 26 26Z" fill="none"
          stroke="#FFFFFF" strokeWidth="4" strokeLinejoin="round" />
      </Svg>
      <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        maxFontSizeMultiplier={1.25} numberOfLines={1}>
        <Text style={{ color: colors.text, fontSize: size, fontWeight: "800", letterSpacing: -0.03 * size }}>onesa</Text>
        <Text style={{ color: colors.brandSoft, fontSize: Math.max(12, size * 0.43), fontWeight: "400" }}>{"  "}drone</Text>
      </Text>
    </View>
  );
}
