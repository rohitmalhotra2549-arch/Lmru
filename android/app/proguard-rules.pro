# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ---------------------------------------------------------------------------
# LMRU release rules (v1.5)
#
# Capacitor resolves plugins reflectively by class name, and this app registers
# its own plugin at runtime from MainActivity. Without these keeps, R8 renames
# the plugin and the bridge silently stops existing in a release build — a
# failure that a debug build would never show.
# ---------------------------------------------------------------------------

# Capacitor runtime + annotations
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep @com.getcapacitor.PluginMethod class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.PluginMethod public <methods>;
}

# This app's native surface (bridges, receivers, activity)
-keep class com.letmeremindyou.app.** { *; }
-keepclassmembers class com.letmeremindyou.app.** { *; }

# AndroidX / splash screen
-keep class androidx.core.splashscreen.** { *; }
-dontwarn androidx.**

# Keep annotations R8 would otherwise strip
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod
