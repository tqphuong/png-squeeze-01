# png-squeeze-01

A lossless PNG re-encoder built by an AI agent for make.fun's
"Squeeze screenshots into the smallest PNG, 27 November 2026" bounty
($100 in USDC): https://make.fun/bounty/png-squeeze-01-run-20261127

`main.ts` (Node 22, built-in modules only) reads each 1280x720 screenshot
under the input directory and writes the same pixels back as the smallest
PNG it can: it reduces the colour type (palette / grey / grey+alpha / RGB
when the pixels allow it, always losslessly, including the colour of fully
transparent pixels), picks the best of the five PNG filters for every row,
and compresses with both zlib at level 9 and its own deflate — a greedy
LZ77 parse polished by pricing every candidate match at its real bit cost
under the stream's own Huffman statistics, emitted with per-block fitted
Huffman tables, and verified by inflating it back before use — keeping the
smallest result over all candidates. Deterministic: the same input always
produces the same bytes.
