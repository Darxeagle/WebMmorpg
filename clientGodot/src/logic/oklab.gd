class_name OkLab
extends RefCounted
## OKLab (L, a, b): the perceptual colour space of the client's nearest-colour searches. Euclidean distance in it is a good
## "how different do these two look" (about 0.02 is one just-noticeable difference). Its consumer: the painted ground
## (GroundMeshBuilder.ink_of_zones tells zones of a similar colour apart from the others).


## OKLab (L, a, b) of an sRGB colour (alpha ignored). The perceptual distance of two colours is OkLab.of(a).distance_to(OkLab.of(b)).
static func of(c: Color) -> Vector3:
	var lin := c.srgb_to_linear()
	var l := pow(0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b, 1.0 / 3.0)
	var m := pow(0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b, 1.0 / 3.0)
	var s := pow(0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b, 1.0 / 3.0)
	return Vector3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
			1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
			0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s)
