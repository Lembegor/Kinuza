#!/usr/bin/env bash
# Builds libmpv and ffmpeg for Android under the LGPL, the way the macOS port uses them: no GPL and no nonfree parts.
#   NDK=<path to the NDK> WORK=<folder for sources and objects> scripts/android-libs/build.sh [arm64-v8a|x86_64]
# Works on Linux and in MSYS2 on Windows. Needs: bash, gcc for the build machine, make, meson, ninja, pkgconf, autotools, gperf, python + jinja2, git.
# The steps follow mpv-android's buildscripts (MIT). mpv only reads Kinuza's own server on 127.0.0.1, so TLS, curl and Lua stay out.
set -euo pipefail

abi="${1:-arm64-v8a}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
: "${NDK:?set NDK to the Android NDK folder}"
: "${WORK:?set WORK to a folder for sources and objects}"
jobs="${JOBS:-$(nproc)}"
api=29

v_mpv=v0.42.0
v_ffmpeg=n9.1
v_libplacebo=v7.387.0
v_libass=0.17.5
v_dav1d=1.5.5
v_unibreak=8.0.1
v_harfbuzz=15.2.0
v_fribidi=1.0.18
v_freetype=2.15.0
v_libxml2=2.15.4
v_fontconfig=2.18.4

case "$abi" in
  arm64-v8a) triple=aarch64-linux-android; family=aarch64; cpu=armv8-a ;;
  x86_64) triple=x86_64-linux-android; family=x86_64; cpu=generic ;;
  *) echo "Unknown ABI $abi" >&2; exit 1 ;;
esac

toolchain="$(echo "$NDK"/toolchains/llvm/prebuilt/*)"
export PATH="$toolchain/bin:$PATH"
src="$WORK/src"
obj="$WORK/$abi"
prefix="$obj/prefix"
mkdir -p "$src" "$obj" "$prefix"

export CC="$triple$api-clang" CXX="$triple$api-clang++" AR=llvm-ar RANLIB=llvm-ranlib NM=llvm-nm STRIP=llvm-strip
# Android 15 devices may use 16 KB memory pages, and NDK 27 still aligns to 4 KB by itself.
page=(-Wl,-z,max-page-size=16384)
export LDFLAGS="${page[*]}"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH PKG_CONFIG_SYSROOT_DIR

cat > "$obj/cross.txt" <<CROSS
[built-in options]
buildtype = 'release'
default_library = 'static'
wrap_mode = 'nodownload'
prefix = '$prefix'
libdir = 'lib'
c_link_args = ['${page[0]}']
cpp_link_args = ['${page[0]}']
[binaries]
c = '$CC'
cpp = '$CXX'
ar = 'llvm-ar'
nm = 'llvm-nm'
strip = 'llvm-strip'
# Our own libraries are static, so their private dependencies have to be named too.
pkg-config = ['pkg-config', '--static']
[host_machine]
system = 'android'
cpu_family = '$family'
cpu = '$family'
endian = 'little'
CROSS

clone() { # folder, address, tag
  [ -d "$src/$1" ] && return
  git clone --quiet --depth 1 --recurse-submodules --shallow-submodules --branch "$3" "$2" "$src/$1"
  local patch
  for patch in "$here/patches/$1"-*.patch; do
    # A checkout on Windows may have changed the line endings, which git would refuse.
    [ -f "$patch" ] && tr -d '\r' < "$patch" | git -C "$src/$1" apply
  done
  return 0
}
sources() {
  local gitlab=https://gitlab.freedesktop.org github=https://github.com
  clone mpv $github/mpv-player/mpv $v_mpv
  clone ffmpeg $github/FFmpeg/FFmpeg $v_ffmpeg
  clone libplacebo $github/haasn/libplacebo $v_libplacebo
  clone libass $github/libass/libass $v_libass
  clone dav1d $github/videolan/dav1d $v_dav1d
  clone freetype $gitlab/freetype/freetype.git "VER-${v_freetype//./-}"
  clone fontconfig $gitlab/fontconfig/fontconfig.git $v_fontconfig
  clone libxml2 https://gitlab.gnome.org/GNOME/libxml2.git "v$v_libxml2"
  clone fribidi $github/fribidi/fribidi "v$v_fribidi"
  clone harfbuzz $github/harfbuzz/harfbuzz $v_harfbuzz
  clone unibreak $github/adah1972/libunibreak "libunibreak_${v_unibreak//./_}"
}

# Runs a build step once; `touch`ing nothing on failure lets the next run pick up where this one stopped.
step() {
  local name="$1"
  [ -f "$obj/$name.done" ] && return
  echo "== $abi: $name"
  # Not inside `if`: bash would stop heeding `set -e` in the step.
  local code=0
  set +e
  (set -e; "build_$name") > "$obj/$name.log" 2>&1
  code=$?
  set -e
  if [ $code -ne 0 ]; then
    tail -40 "$obj/$name.log" >&2
    echo "$name failed, the whole log is in $obj/$name.log" >&2
    exit 1
  fi
  touch "$obj/$name.done"
}

with_meson() { # folder, options...
  local name="$1"; shift
  rm -rf "$obj/$name"
  # Meson reads the compilers from the cross file and takes CC/CXX for the build machine.
  env -u CC -u CXX -u LDFLAGS meson setup "$obj/$name" "$src/$name" --cross-file "$obj/cross.txt" "$@"
  ninja -C "$obj/$name" -j"$jobs" install
}

with_configure() { # folder, options...
  local name="$1"; shift
  [ -x "$src/$name/configure" ] || (cd "$src/$name" && NOCONFIGURE=1 ./autogen.sh || autoreconf -fi)
  rm -rf "$obj/$name"; mkdir "$obj/$name"
  (cd "$obj/$name" && "$src/$name/configure" --host="$triple" --prefix="$prefix" --with-pic --enable-static --disable-shared "$@" && make -j"$jobs" && make install)
}

build_dav1d() { with_meson dav1d -Denable_tests=false -Denable_tools=false -Dstack_alignment=16; }
build_libxml2() { with_meson libxml2 -Dminimum=true -Dpush=enabled -Dsax1=enabled; }
build_freetype() { with_meson freetype -Dbrotli=disabled -Dbzip2=disabled -Dharfbuzz=disabled -Dpng=disabled -Dzlib=internal; }
build_fribidi() { with_meson fribidi -Dtests=false -Ddocs=false -Dbin=false; }
build_harfbuzz() { with_meson harfbuzz -Dtests=disabled -Ddocs=disabled -Dutilities=disabled -Dsubset=disabled; }
build_fontconfig() { with_meson fontconfig -Dtests=disabled -Ddoc=disabled -Dtools=disabled -Dnls=disabled -Dxml-backend=libxml2; }
build_unibreak() { with_configure unibreak; }
build_libass() { with_configure libass --enable-libunibreak --enable-fontconfig; }
build_libplacebo() {
  with_meson libplacebo -Dvulkan=disabled -Ddemos=false
  # Meson leaves the C++ library out of the .pc file: https://github.com/mesonbuild/meson/issues/11300
  sed -i '/^Libs:/ s|$| -lc++_static -lc++abi|' "$prefix/lib/pkgconfig/libplacebo.pc"
}

# Shared FFmpeg serves both mpv and the ffmpeg program, which converts, probes and makes thumbnails for Kinuza.
build_ffmpeg() {
  rm -rf "$obj/ffmpeg"; mkdir "$obj/ffmpeg"
  cd "$obj/ffmpeg"
  "$src/ffmpeg/configure" --prefix="$prefix" --target-os=android --enable-cross-compile --arch="$family" --cpu="$cpu" \
    --cc="$CC" --cxx="$CXX" --ar=llvm-ar --nm=llvm-nm --ranlib=llvm-ranlib --strip=llvm-strip --pkg-config=pkg-config \
    --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib ${page[*]}" \
    --enable-shared --disable-static --enable-jni --enable-mediacodec --enable-libdav1d --disable-vulkan \
    --disable-doc --disable-debug --disable-autodetect --enable-zlib --disable-ffplay --disable-ffprobe --disable-indevs --disable-outdevs \
    --enable-indev=lavfi \
    --disable-encoders --enable-encoder=mjpeg,png,aac,ac3,srt,subrip,ass,webvtt,pcm_s16le,h264_mediacodec,wrapped_avframe \
    --disable-muxers --enable-muxer=matroska,mp4,mov,mpegts,hls,adts,srt,ass,webvtt,image2,image2pipe,pcm_s16le,null
  make -j"$jobs"
  make install
}

build_mpv() {
  with_meson mpv --default-library shared -Dgpl=false -Dlibmpv=true -Dcplayer=false -Dmanpage-build=disabled \
    -Diconv=disabled -Dlua=disabled -Djavascript=disabled -Dlibcurl=disabled -Dvulkan=disabled -Dgl=enabled -Degl-android=enabled
}

collect() {
  local out="$root/src-tauri/resources/bin/android/$abi" readelf=llvm-readelf file
  rm -rf "$out"; mkdir -p "$out"
  cp "$prefix"/lib/lib{mpv,avcodec,avdevice,avformat,avfilter,avutil,swresample,swscale}.so "$out/"
  # Android only unpacks and lets run files that look like libraries.
  cp "$prefix/bin/ffmpeg" "$out/libffmpeg.so"
  for file in "$out"/*.so; do
    llvm-strip --strip-unneeded "$file"
    if $readelf -lW "$file" | awk '$1 == "LOAD" && $NF != "0x4000" { bad = 1 } END { exit !bad }'; then
      echo "$file is not aligned to 16 KB pages" >&2; exit 1
    fi
  done
  # A library that is needed but not packed would only show on the tablet, as a crash at launch.
  for file in $($readelf -d "$out"/*.so | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p' | sort -u); do
    [ -f "$out/$file" ] || [ -f "$toolchain/sysroot/usr/lib/$triple/$api/$file" ] || { echo "$file is needed but not packed" >&2; exit 1; }
  done
  (cd "$out" && sha256sum *.so)
}

sources
for name in dav1d libxml2 freetype fribidi harfbuzz unibreak fontconfig libass libplacebo ffmpeg mpv; do step "$name"; done
collect
