"""Build two auxiliary sprites from a character token's alpha silhouette (not
the character artwork), both derived from the RAW BiRefNet cutout (i.e. the
character's own silhouette, before add_sticker_outline.py's 16px outline is
added) -- in practice regen_all_npc_outlines.py passes the final live sprite
instead, since a raw pre-outline cutout isn't preserved once an NPC ships.

1. "blob" sprite -- solid black fill of the silhouette dilated outward by
   `--blob-radius` px (no character art drawn on top, just the expanded
   black shape).
2. "ring" sprite -- a black band that starts `--ring-inner` px out from the
   ORIGINAL silhouette edge and ends `--ring-outer` px out (default 8 to 10,
   i.e. a 2px-thick band sitting outside the blob, not touching it -- blob
   ends at 4px, ring starts at 8px).

Works in the input's own native resolution by default -- pass --token-height
to force-rescale first ONLY if you specifically need that (e.g. batch-
generating from a mixed-resolution source set at a common working size).
Do NOT use it to normalize every NPC to one height: the client draws each
NPC's blob/ring at ITS OWN saved pixel dimensions directly against that same
NPC's own (un-rescaled) live sprite (see clientGodot/src/logic/token_sizing.gd), so
baking the outline in a rescaled coordinate space makes its absolute pixel
size correspond to the wrong scale the moment the input isn't already
exactly --token-height tall -- e.g. Wall Rat's 72x55 sprite generated a
104x85 blob under the old hardcoded 72 default, only ~10px of which was
real dilation+trim margin; the other ~22px was pure scale-mismatch from
forcing a 55-tall character into a 72-tall working space. See BUGS.md.

The source is padded BEFORE dilation (otherwise the ring/blob get clipped by
the canvas edge whenever the character's silhouette already touches the
image border). A small soft-blur pass gives both sprites a slightly
anti-aliased (not razor-hard binary) edge.

Usage: python make_outline_sprites.py <cutout.png> <out_blob.png> <out_ring.png> \
    [--token-height N] [--blob-radius 4] [--ring-inner 8] [--ring-outer 10] [--soft-blur 0.5]
"""
import argparse
import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage


def disk(radius):
    y, x = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    return (x * x + y * y) <= radius * radius + 0.5


def trim(im, pad=2, alpha_thresh=5):
    a = np.array(im.split()[3])
    mask = a > alpha_thresh
    if not mask.any():
        return im
    rows = np.where(mask.any(axis=1))[0]
    cols = np.where(mask.any(axis=0))[0]
    l, t, r, b = int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1
    l, t = max(0, l - pad), max(0, t - pad)
    r, b = min(im.width, r + pad), min(im.height, b + pad)
    return im.crop((l, t, r, b))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("token")
    ap.add_argument("out_blob")
    ap.add_argument("out_ring")
    ap.add_argument("--token-height", type=int, default=None,
                     help="Force-rescale the input to this height before dilating. Leave unset (default) to "
                          "work in the token's own native resolution instead -- forcing every NPC to a fixed "
                          "height regardless of its actual sprite dimensions used to bake the outline's pixel "
                          "scale to match a DIFFERENT size than the live sprite it's drawn against (a 72px-tall "
                          "sprite was fine since 72 was also this flag's old default, but anything shorter/wider, "
                          "e.g. Wall Rat's 72x55, got its outline generated in a ~1.3x-larger working space, "
                          "producing a blob/ring oversized relative to the real sprite -- see BUGS.md).")
    ap.add_argument("--blob-radius", type=int, default=4)
    ap.add_argument("--ring-inner", type=int, default=8)
    ap.add_argument("--ring-outer", type=int, default=10)
    ap.add_argument("--soft-blur", type=float, default=0.5, help="alpha-edge blur, softens the hard binary edge")
    ap.add_argument("--color", type=str, default="255,255,255", help="fill color, default white")
    args = ap.parse_args()
    fill_color = tuple(int(c) for c in args.color.split(","))

    im = Image.open(args.token).convert("RGBA")
    if args.token_height is not None:
        new_w = int(im.width * (args.token_height / im.height))
        im = im.resize((new_w, args.token_height), Image.LANCZOS)

    # pad so the largest dilation (ring-outer) has room to expand into --
    # otherwise a silhouette that already touches the resized canvas edge
    # clips the outermost ring
    max_radius = max(args.blob_radius, args.ring_outer)
    pad = max_radius + int(np.ceil(args.soft_blur)) + 2
    padded = Image.new("RGBA", (im.width + pad * 2, im.height + pad * 2), (0, 0, 0, 0))
    padded.paste(im, (pad, pad), im)
    im = padded

    alpha = np.array(im.split()[3])
    base_mask = alpha > 127

    blob_mask = ndimage.binary_dilation(base_mask, structure=disk(args.blob_radius))
    ring_outer_mask = ndimage.binary_dilation(base_mask, structure=disk(args.ring_outer))
    ring_inner_mask = ndimage.binary_dilation(base_mask, structure=disk(args.ring_inner))
    ring_mask = ring_outer_mask & ~ring_inner_mask

    def to_rgba(mask):
        h, w = mask.shape
        alpha_arr = mask.astype(np.uint8) * 255
        if args.soft_blur > 0:
            alpha_im = Image.fromarray(alpha_arr).filter(ImageFilter.GaussianBlur(args.soft_blur))
            alpha_arr = np.array(alpha_im)
        out = np.zeros((h, w, 4), dtype=np.uint8)
        out[..., 0] = fill_color[0]
        out[..., 1] = fill_color[1]
        out[..., 2] = fill_color[2]
        out[..., 3] = alpha_arr
        return Image.fromarray(out, mode="RGBA")

    blob_im = trim(to_rgba(blob_mask))
    ring_im = trim(to_rgba(ring_mask))

    blob_im.save(args.out_blob)
    ring_im.save(args.out_ring)
    print(f"saved {args.out_blob} {blob_im.size}")
    print(f"saved {args.out_ring} {ring_im.size}")


if __name__ == "__main__":
    main()
