import io
import json
import re
from datetime import datetime
from zipfile import ZipFile

from pypdf import PdfReader

from autonavlog.storage.reference_data import ReferenceDataCatalogRepository
from scripts.reference.build_aip_runtime import ROOT, digest, require

REF = ROOT / "data/reference"
VOR = ROOT / "src/autonavlog/nav/data/vor_stations.json"
DMS = r"(\d{6}(?:\.\d+)?)N/?(\d{7}(?:\.\d+)?)E"
DECL = r"(\d+)(?:°W|W°)/(\d{4})"


def one(pattern, text, key):
    hits = re.findall(pattern, text)
    require(len(hits) == 1, key)
    return hits[0]


def compact(page):
    return "".join(page.extract_text().split()).upper()


def degrees(dms):
    whole = dms.split(".")[0]
    minutes, seconds = int(whole[-4:-2]), float(dms[len(whole) - 2 :])
    require(minutes < 60 and seconds < 60, dms)
    return int(whole[:-4]) + minutes / 60 + seconds / 3600


def airport(code, text):
    require(f"{code}AD2.2AERODROME" in text, code)
    lat, lon = one(r"1ARPCOORDINATESANDSITEATAD" + DMS, text, code)
    elev = one(r"3ELEVATION/REFERENCETEMPERA-?TURE(\d+(?:\.\d+)?)FT", text, code)
    return dict(
        latitude_deg=round(degrees(lat), 10),
        longitude_deg=round(degrees(lon), 10),
        elevation_ft_msl=float(elev),
    )


def ad_index(archive, cycle):
    index = {}
    for name in archive.namelist():
        if name == "AD2_Combine/":
            continue
        match = re.fullmatch(r"AD2_Combine/([A-Z]{4})__(\d{8})\.pdf", name)
        require(match and match[2] <= cycle and match[1] not in index, name)
        index[match[1]] = name
    return index


def page_dates(text, cycle):
    effective, published = one(r"\(EFF:(\d+[A-Z]{3}\d{4})\)→?(\d+/\d+/\d{2})", text, cycle)
    eff = datetime.strptime(effective, "%d%b%Y").date()
    pub = datetime.strptime(published, "%d/%m/%y").date()
    require(pub <= eff and eff.isoformat().replace("-", "") <= cycle, cycle)
    return {"effective": eff.isoformat(), "published": pub.isoformat()}


def edition(output, registered, cycle, files, arp, service, checklist=None):
    rows, sources = [], {}
    for code, row in sorted(registered.airports.items()):
        name, data = files(code)
        text = compact(PdfReader(io.BytesIO(data)).pages[0])
        values = airport(code, text)
        dates = page_dates(text, cycle)
        if checklist is not None:
            require(dates == checklist[code], code)
        for attr, value in zip(("latitude_deg", "longitude_deg"), arp[code], strict=True):
            require(round(values[attr], 6) == round(value, 6), f"{code} {attr}")
        sources[code] = dict(file=name, sha256=digest(data), page=1, **dates)
        rows.append(
            row.model_copy(
                update={
                    **values,
                    "source": f"JCAB {service} AD 2.2",
                    "source_revision": f"{cycle} {name}",
                }
            )
        )
    catalog = ReferenceDataCatalogRepository(output).publish_revision(
        dataset_id=registered.manifest.dataset_id,
        revision=cycle,
        activate=False,
        airports=rows,
        points=list(registered.points.values()),
        check_points=list(registered.check_points.values()),
    )
    return catalog, sources


def rjfm(pdf, radio, boundary):
    r = json.loads((REF / "rjfm/rjfm-reference.json").read_bytes())
    runway = r["runway"]
    data = compact(pdf.pages[4])
    require("RJFMAD2.12RUNWAY" in data, "RJFM AD 2.12")
    bearings = one(r"0927(\d+\.\d+)°(\d+\.\d+)°(\d+)×(\d+)\3×\4", data, "09/27")
    require(list(map(float, bearings[2:])) == [runway["length_m"], runway["width_m"]], "RWY")
    heights = re.findall(r"THRELEV:([\d.]+)FT", data)
    for code, coords, bearing, elevation in zip(
        ("09", "27"), re.findall(DMS, data), bearings[:2], heights, strict=True
    ):
        end = runway["ends"][code]
        require(
            [float(bearing), float(elevation)]
            == [end["true_bearing_deg"], end["threshold_elevation_ft_msl"]],
            code,
        )
        check_position(end["threshold"], coords, code)
    data = compact(pdf.pages[8])
    require("RJFMAD2.19RADIO" in data, "RJFM AD 2.19")
    station = r["mze"]
    vor = one(r"VOR\(" + DECL + r"\)MZE([\d.]+)MHZH24" + DMS, data, "AD MZE")
    dme = one(r"DMEMZE\d+MHZCH-\d+XH24" + DMS + r"(\d+)FT", data, "DME")
    enr = one(
        r"VOR/DME\(DECL\.:"
        + DECL
        + r"\)MZE([\d.]+)MHZ\d+MHZ\(CH-\d+X\)H24"
        + DMS
        + r"[\d.]+M\((\d+)FT\)",
        radio,
        "ENR MZE",
    )
    require(vor == enr[:-1] and dme == enr[-3:], "AD/ENR MZE")
    check_position(station["position"], vor[-2:], "MZE")
    require(
        [-int(vor[0]), int(vor[1]), float(vor[2]), float(dme[2])]
        == [
            station[k]
            for k in (
                "station_declination_deg",
                "station_declination_epoch",
                "frequency_mhz",
                "elevation_ft_msl",
            )
        ],
        "MZE",
    )
    path = REF / "rjfm-inbound-guidance/artifacts/ks4-3-enr-5-3-21-normalized.json"
    vertices = json.loads(path.read_bytes())["vertices"]
    points = "".join(
        f"({i}){v['latitude_dms']}/{v['longitude_dms']}" for i, v in enumerate(vertices, 1)
    )
    require(
        "4-3-30THEAIRSPACEBOUNDEDBYTHESTRAIGHTLINESANDTHEMINORARCCONNECTING"
        "THEFOLLOWINGPOINTS." + points + "THENCETOPOINT(1)THELINECONNECTINGPOINT(3)"
        "AND(4)ISMINORARCWITHARADIUSOF10NMFROMMIYAZAKIVOR/DME(MZE)." in boundary,
        "KS4-3",
    )


def check_position(expected, coords, key):
    for field, value in zip(("latitude_deg", "longitude_deg"), coords, strict=True):
        require(round(expected[field], 6) == round(degrees(value), 6), key)


def navigation(directory, cycle, index, archive, facilities):
    enr = PdfReader(directory / f"ENR_{cycle}.pdf")
    chapters = {
        i.title.split()[1]: enr.get_destination_page_number(i)
        for section in enr.outline
        if isinstance(section, list)
        for i in section
        if not isinstance(i, list) and i.title.startswith("ENR ")
    }
    radio = "".join(compact(p) for p in enr.pages[chapters["4.1"] : chapters["4.2"]])
    boundary = compact(enr.pages[chapters["5.3"] + 20])
    require("ENR5.3-21" in boundary, "ENR 5.3-21")

    def ad(code):
        return PdfReader(io.BytesIO(archive.read(index[code])))

    rjfm(ad("RJFM"), radio, boundary)
    catalog = json.loads(VOR.read_bytes())
    result = {}
    for item in catalog["stations"] + catalog["departure_only_stations"]:
        key = item["identifier"]
        raw, coords = facilities[key]
        if "frequency_mhz" in item:
            require(float(raw["FREQ"]) == item["frequency_mhz"], key)
            for field, value in zip(("latitude_deg", "longitude_deg"), coords, strict=True):
                require(round(item[field], 6) == round(value, 6), key)
        if key == "SUC":
            variation = one(r"VOR\(DECL\.:" + DECL + r"\)SUC", radio, key)[0]
            source = "ENR 4.1"
        elif key == "TSC":
            variation = one(r"MAGVAR/ANNUALCHANGE(\d+)°W", compact(ad("RJOS").pages[0]), key)
            source = "RJOS AD 2.2"
        else:
            code = item["source_file"][:4]
            pdf = ad(code)
            page = item["source_page"]
            pattern = r"VOR\(" + DECL + r"\)" + key + r"[\d.]+MHZ"
            matches = [
                (i, re.findall(pattern, compact(pdf.pages[i - 1])))
                for i in range(max(page - 1, 1), min(page + 1, len(pdf.pages)) + 1)
            ]
            found = [(i, v) for i, vs in matches for v in vs]
            require(len(found) == 1, key)
            page, (variation, _) = found[0]
            source = f"{index[code]} p.{page}"
        result[key] = dict(source=source, before=item["variation_west_deg"], after=int(variation))
    return result


def new_edition(directory, output, registered, cycle, arp, facilities):
    pages = PdfReader(directory / f"Check_list_{cycle}.pdf").pages
    text = " ".join(" ".join(p.extract_text().split()) for p in pages)
    rows = re.findall(r"([A-Z]{4}) AD 2-1 (\d+ [A-Z]{3} \d{4}) (\d+/\d+/\d+)", text)
    checklist = {
        code: page_dates(f"(EFF:{eff.replace(' ', '')}){pub}", cycle) for code, eff, pub in rows
    }
    require(len(checklist) == len(rows) and checklist.keys() == arp.keys(), "GEN 0.4")
    with ZipFile(directory / "AD2_Combine.zip") as archive:
        index = ad_index(archive, cycle)
        require(index.keys() == arp.keys(), "AD 2/ARP")
        catalog, sources = edition(
            output,
            registered,
            cycle,
            lambda code: (index[code], archive.read(index[code])),
            arp,
            "S2002",
            checklist,
        )
        return catalog, sources, navigation(directory, cycle, index, archive, facilities)
