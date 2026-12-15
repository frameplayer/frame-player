---
"frameplayer": patch
---

AV1 films seek faster without hardware decoding

On computers whose graphics hardware does not decode AV1, jumping to an exact place and the preview over the seekbar leave out the frames nobody will see. With the three threads the preview uses, a jump in a 4K 60 fps film took about half the time.
