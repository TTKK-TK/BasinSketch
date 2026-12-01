"""Generate the synthetic terrace and cross-check BasinSketch files with GDAL."""
import argparse
import csv
import io
import math
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

from osgeo import gdal, osr

gdal.UseExceptions()
osr.UseExceptions()
gdal.SetConfigOption("GDAL_PAM_ENABLED", "NO")
gdal.SetConfigOption("GTIFF_POINT_GEO_IGNORE", "FALSE")
ROOT = Path(__file__).resolve().parents[1]
TYPES = {gdal.GDT_Byte: "B", gdal.GDT_Int16: "h", gdal.GDT_UInt16: "H", gdal.GDT_Int32: "i",
         gdal.GDT_UInt32: "I", gdal.GDT_Float32: "f", gdal.GDT_Float64: "d"}
if hasattr(gdal, "GDT_Int8"):
    TYPES[gdal.GDT_Int8] = "b"


def create(path, cols, rows, values, dtype=gdal.GDT_Float32, options=(), point=False,
           epsg=32633, transform=(500000, 10, 0, 4600040, 0, -10), nodata=-9999):
    ds = gdal.GetDriverByName("GTiff").Create(str(path), cols, rows, 1, dtype, options=list(options))
    if epsg:
        crs = osr.SpatialReference()
        crs.ImportFromEPSG(epsg)
        ds.SetProjection(crs.ExportToWkt())
    ds.SetGeoTransform(transform)
    ds.SetMetadataItem("AREA_OR_POINT", "Point" if point else "Area")
    band = ds.GetRasterBand(1)
    if nodata is not None:
        band.SetNoDataValue(nodata)
    raw = struct.pack("=" + TYPES[dtype] * len(values), *values)
    band.WriteRaster(0, 0, cols, rows, raw, buf_type=dtype)
    band = None
    ds = None


def terrace(path):
    cols, rows = 32, 24
    values = []
    for y in range(rows):
        for x in range(cols):
            base = 140 + 2 * (rows - 1 - y) + abs(x - (15 + round(3 * math.sin(y / 5))))
            pit = 42 * math.exp(-((x - 9) ** 2 / 10 + (y - 13) ** 2 / 7))
            ridge = 19 * math.exp(-((x - 23) ** 2 / 15 + (y - 8) ** 2 / 18))
            values.append(-9999 if x < 2 and y < 2 else round(base + ridge - pit))
    create(path, cols, rows, values, gdal.GDT_Int16,
           ["TILED=YES", "BLOCKXSIZE=16", "BLOCKYSIZE=16", "COMPRESS=DEFLATE", "PREDICTOR=2"],
           transform=(500000, 10, 0, 4600240, 0, -10))


def cli(path, fmt, *args, ok=True):
    run = subprocess.run(["node", "tools/basin.mjs", str(path), "--format", fmt, *args],
                         cwd=ROOT, capture_output=True, check=False)
    if (run.returncode == 0) != ok:
        raise AssertionError((run.returncode, run.stderr.decode("utf8", "replace")))
    return run.stdout if ok else run.stderr


def unpack(ds):
    band = ds.GetRasterBand(1)
    raw = band.ReadRaster(buf_type=gdal.GDT_Float64)
    return list(struct.unpack("=" + "d" * (ds.RasterXSize * ds.RasterYSize), raw))


class GDALReference(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="basinsketch-geotiff-")
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def test_area_and_point_centres_and_all_five_export_layers(self):
        for point in (False, True):
            p = self.folder / f"input-{point}.tif"
            opts = ["ENDIANNESS=BIG", "TILED=YES", "BLOCKXSIZE=16", "BLOCKYSIZE=16", "COMPRESS=DEFLATE"] if point else ["BLOCKYSIZE=1"]
            create(p, 2, 2, [-1.125, 12.5, -9999, 8.25], options=opts, point=point)
            profile = list(csv.DictReader(io.StringIO(cli(p, "profile", "--cell", "0,0").decode())))
            self.assertEqual((float(profile[0]["x"]), float(profile[0]["y"])), (500005, 4600035))
            self.assertEqual(int(profile[0]["elevation_cm"]), -113)
            for layer in ("original", "filled", "depth", "accumulation", "basins"):
                out = self.folder / f"{layer}-{point}.tif"
                out.write_bytes(cli(p, layer + "-tif"))
                ds = gdal.Open(str(out))
                self.assertEqual(ds.GetGeoTransform(), (500000, 10, 0, 4600040, 0, -10))
                self.assertEqual(ds.GetSpatialRef().GetAuthorityCode(None), "32633")
                self.assertEqual(ds.GetMetadataItem("AREA_OR_POINT"), "Point" if point else "Area")
                integer = layer in ("accumulation", "basins")
                band = ds.GetRasterBand(1)
                self.assertEqual(band.DataType, gdal.GDT_Int32 if integer else gdal.GDT_Float64)
                self.assertEqual(band.GetUnitType(),"" if integer else "m")
                a = unpack(ds)
                self.assertEqual(a[2], band.GetNoDataValue())
                self.assertEqual([a[0], a[1], a[3]], {"original": [-1.13,12.5,8.25], "filled": [-1.13,12.5,8.25],
                    "depth":[0,0,0],"accumulation":[1,1,1],"basins":[0,1,3]}[layer])
                band = ds = None

    def test_signed_unsigned_float_and_edge_tiles(self):
        for dtype in TYPES:
            p = self.folder / f"edge-{dtype}.tif"
            values = [(r * 17 + c*3) % 181 for r in range(19) for c in range(37)]
            options = ["TILED=YES","BLOCKXSIZE=16","BLOCKYSIZE=16","COMPRESS=DEFLATE","ENDIANNESS=BIG"]
            if dtype in (gdal.GDT_Float32, gdal.GDT_Float64):
                values[0] = float("nan")
                nodata = float("nan")
            else:
                options.append("PREDICTOR=2")
                if TYPES[dtype] in ("b","h","i"):
                    values=[v%121-60 for v in values]
                    nodata=-120
                else: nodata=250
                values[0] = nodata
            create(p, 37, 19, values, dtype, options, nodata=nodata)
            out = self.folder / "roundtrip.tif"
            out.write_bytes(cli(p, "original-tif"))
            ds = gdal.Open(str(out))
            self.assertEqual(unpack(ds)[1:], values[1:])
            self.assertEqual(unpack(ds)[0], ds.GetRasterBand(1).GetNoDataValue())
            ds = None

    def test_geographic_rotated_unknown_crs_unsupported_compression_and_scale(self):
        for name, kw in [
            ("geographic",dict(epsg=4326)), ("unknown",dict(epsg=26917)),
            ("rotated",dict(transform=(0,10,1,100,0,-10))),
            ("rectangular",dict(transform=(0,10,0,100,0,-5))),
            ("lzw",dict(options=["COMPRESS=LZW"])), ("float-predictor",dict(options=["COMPRESS=DEFLATE","PREDICTOR=3"])),
        ]:
            p=self.folder / (name+".tif")
            create(p,2,2,[1,2,3,4],**kw)
            self.assertGreater(len(cli(p,"json",ok=False)),0)
        p=self.folder/"scaled.tif"
        create(p,2,2,[1,2,3,4])
        ds = gdal.Open(str(p), gdal.GA_Update)
        ds.GetRasterBand(1).SetUnitType("feet")
        ds = None
        self.assertIn(b"metres",cli(p,"json",ok=False))

    def test_physical_scale_and_offset_after_raw_nodata_comparison(self):
        p=self.folder/"packed.tif"
        create(p,2,2,[0,1,-9999,160],gdal.GDT_Int16)
        ds = gdal.Open(str(p), gdal.GA_Update)
        band = ds.GetRasterBand(1)
        band.SetScale(.125)
        band.SetOffset(-12.5)
        band.SetUnitType("m")
        band.SetDescription("packed terrain")
        band = ds = None
        result = self.folder / "physical.tif"
        result.write_bytes(cli(p, "original-tif"))
        ds = gdal.Open(str(result))
        values = unpack(ds)
        self.assertEqual(values,[-12.5,-12.38,ds.GetRasterBand(1).GetNoDataValue(),7.5])
        self.assertIn(ds.GetRasterBand(1).GetScale(),(None,1))

    def test_checked_in_synthetic_terrace_uses_the_authored_values(self):
        expected = self.folder / "terrace.tif"
        terrace(expected)
        a = gdal.Open(str(expected))
        b = gdal.Open(str(ROOT / "examples" / "terrace-utm.tif"))
        self.assertEqual(a.GetGeoTransform(),b.GetGeoTransform())
        self.assertEqual(unpack(a),unpack(b))
        self.assertEqual(b.GetSpatialRef().GetAuthorityCode(None),"32633")

    def test_local_ascii_output_and_new_file_protection(self):
        target=self.folder/"local.tif"
        output=cli(ROOT/"examples"/"demo.asc","original-tif","--output",str(target))
        self.assertEqual(output,b"")
        ds=gdal.Open(str(target))
        self.assertIsNone(ds.GetSpatialRef())
        self.assertEqual(ds.GetGeoTransform(),(0,25,0,1950,0,-25))
        ds=None
        before=target.read_bytes()
        self.assertGreater(len(cli(target,"original-tif","--output",str(target),ok=False)),0)
        self.assertEqual(before,target.read_bytes())


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--example",type=Path,help="write the illustrative terrace to this TIFF path")
    parser.add_argument("--browser-dir",type=Path,help="independently verify six files downloaded by browser-smoke")
    args=parser.parse_args()
    if args.example:
        terrace(args.example)
    elif args.browser_dir:
        for layer, expected in [("original",126),("filled",152),("depth",26),("accumulation",1),("basins",748),("edited",128)]:
            ds=gdal.Open(str(args.browser_dir/(layer+".tif")))
            if ds.GetSpatialRef().GetAuthorityCode(None)!="32633" or ds.GetGeoTransform()!=(500000,10,0,4600240,0,-10):
                raise AssertionError((layer,"georeference"))
            values = unpack(ds)
            band = ds.GetRasterBand(1)
            if values[425]!=expected or values[0]!=band.GetNoDataValue():
                raise AssertionError((layer,values[425],values[0]))
            ds=band=None
        print("GDAL verified the five browser-exported layers and the edited terrain.")
    else:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
