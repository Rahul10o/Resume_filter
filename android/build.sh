#!/usr/bin/env bash
# Minimal HireSift APK build script.
# It uses Android SDK tools directly, so there is no Gradle project to learn.
set -euo pipefail

cd "$(dirname "$0")"

: "${JAVA_HOME:?Set JAVA_HOME to a JDK 17 folder}"
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK folder}"

BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0"
ANDROID_JAR="$ANDROID_HOME/platforms/android-34/android.jar"
BUILD_DIR="$PWD/build"
GEN_DIR="$BUILD_DIR/generated"
CLASS_DIR="$BUILD_DIR/classes"
DEX_DIR="$BUILD_DIR/dex"

rm -rf "$BUILD_DIR"
mkdir -p "$GEN_DIR" "$CLASS_DIR" "$DEX_DIR"

# 1) Compile Android resources (app name, icon) and link them into an APK shell.
"$BUILD_TOOLS/aapt2" compile --dir app/src/main/res -o "$BUILD_DIR/resources.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest app/src/main/AndroidManifest.xml \
  --java "$GEN_DIR" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  "$BUILD_DIR/resources.zip"

# 2) Compile the one Java file plus the generated R.java resource class.
find "$GEN_DIR" app/src/main/java -name '*.java' > "$BUILD_DIR/sources.txt"
"$JAVA_HOME/bin/javac" \
  -source 8 -target 8 \
  -bootclasspath "$ANDROID_JAR" \
  -d "$CLASS_DIR" \
  @"$BUILD_DIR/sources.txt"

# 3) Convert Java .class files to Android classes.dex and add it to the APK.
"$BUILD_TOOLS/d8" --lib "$ANDROID_JAR" --output "$DEX_DIR" $(find "$CLASS_DIR" -name '*.class')
cp "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/with-dex.apk"
(cd "$DEX_DIR" && zip -q "$BUILD_DIR/with-dex.apk" classes.dex)

# 4) Align the APK, then debug-sign it for college demo/manual install.
"$BUILD_TOOLS/zipalign" -f 4 "$BUILD_DIR/with-dex.apk" "$BUILD_DIR/aligned.apk"

DEBUG_KEYSTORE="$HOME/.android/debug.keystore"
mkdir -p "$HOME/.android"
if [ ! -f "$DEBUG_KEYSTORE" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair \
    -keystore "$DEBUG_KEYSTORE" \
    -storepass android -keypass android \
    -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks "$DEBUG_KEYSTORE" \
  --ks-pass pass:android \
  --key-pass pass:android \
  --out "$BUILD_DIR/HireSift.apk" \
  "$BUILD_DIR/aligned.apk"

echo "Built: $BUILD_DIR/HireSift.apk"
