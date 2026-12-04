"""Genera el cierre técnico del Ciclo 9 con evidencias verificadas."""

from __future__ import annotations

import hashlib
import html
from pathlib import Path

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import (
    Image,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "output" / "pdf" / "ciclo9"
EVIDENCE = BASE / "evidencias"
OUTPUT = BASE / "PROBIOLAB_Informe_de_Cierre_Ciclo9.pdf"
MANIFEST = BASE / "MANIFIESTO_SHA256.txt"
LOGO = ROOT / "assets" / "probiolab-logo-print-transparent.png"

NAVY = colors.HexColor("#163F57")
BLUE = colors.HexColor("#247CA3")
GREEN = colors.HexColor("#397B49")
INK = colors.HexColor("#20343E")
MUTED = colors.HexColor("#526772")
PALE = colors.HexColor("#F1F6F8")
LINE = colors.HexColor("#D4E0E6")

STYLE = {
    "title": ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=19, leading=23, textColor=NAVY, spaceAfter=9),
    "h1": ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=12, leading=15, textColor=NAVY, spaceBefore=11, spaceAfter=6, keepWithNext=True),
    "h2": ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=10, leading=13, textColor=BLUE, spaceBefore=8, spaceAfter=4, keepWithNext=True),
    "body": ParagraphStyle("body", fontName="Helvetica", fontSize=8.7, leading=12.2, textColor=INK, spaceAfter=6),
    "small": ParagraphStyle("small", fontName="Helvetica", fontSize=7.7, leading=10.4, textColor=INK, spaceAfter=4),
    "meta": ParagraphStyle("meta", fontName="Helvetica", fontSize=8.2, leading=11, textColor=MUTED, spaceAfter=10),
    "caption": ParagraphStyle("caption", fontName="Helvetica", fontSize=7.4, leading=10, textColor=MUTED, spaceBefore=3, spaceAfter=10),
    "cell": ParagraphStyle("cell", fontName="Helvetica", fontSize=7.3, leading=9.6, textColor=INK),
    "cellhead": ParagraphStyle("cellhead", fontName="Helvetica-Bold", fontSize=7.5, leading=9.7, textColor=colors.white),
}


def paragraph(value: str, style: str = "body") -> Paragraph:
    return Paragraph(html.escape(value), STYLE[style])


def figure(story: list, filename: str, width: float, caption: str) -> None:
    path = EVIDENCE / filename
    if not path.is_file():
        raise FileNotFoundError(path)
    with PILImage.open(path) as source:
        w, h = source.size
    img = Image(str(path), width=width, height=width * h / w)
    img.hAlign = "CENTER"
    story.append(KeepTogether([img, paragraph(caption, "caption")]))


def table(story: list, headings: tuple[str, ...], rows: list[tuple[str, ...]], widths: list[int]) -> None:
    cells = [[paragraph(value, "cellhead") for value in headings]]
    cells.extend([[paragraph(value, "cell") for value in row] for row in rows])
    item = Table(cells, colWidths=widths, repeatRows=1, hAlign="LEFT")
    item.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, PALE]),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(item)


def footer(canvas, doc):
    canvas.saveState()
    page_w, _ = A4
    canvas.setStrokeColor(LINE)
    canvas.line(44, 37, page_w - 44, 37)
    canvas.setFont("Helvetica", 7)
    canvas.setFillColor(MUTED)
    canvas.drawString(44, 24, "PROBIOLAB · Cierre técnico del Ciclo 9 · 04/12/2026")
    canvas.drawRightString(page_w - 44, 24, f"Página {doc.page}")
    canvas.restoreState()


def write_manifest() -> None:
    files = sorted([
        *EVIDENCE.glob("*.png"),
        *EVIDENCE.glob("C9-05-*-descargada.pdf"),
        *EVIDENCE.glob("C9-07-cotizacion-261204-0001-descargada.*"),
        *BASE.glob("*.pdf"),
        BASE / "pruebas-finales.txt",
        BASE / "compilacion-final.txt",
    ])
    MANIFEST.write_text(
        "SHA-256  Archivo\n"
        + "\n".join(
            f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(BASE).as_posix()}"
            for path in files if path.is_file()
        )
        + "\n",
        encoding="utf-8",
    )


def build() -> None:
    BASE.mkdir(parents=True, exist_ok=True)
    story: list = []
    if LOGO.is_file():
        story.append(Image(str(LOGO), width=85, height=52, kind="proportional", hAlign="LEFT"))
        story.append(Spacer(1, 4))
    story.append(paragraph("PROBIOLAB | Informe de cierre · Ciclo 9", "title"))
    story.append(paragraph("4 de diciembre de 2026 · Ciudad de México · Espacio Pruebas", "meta"))
    story.append(paragraph(
        "Resultado del ciclo de QA: las ocho correcciones quedaron verificadas funcionalmente. "
        "C9-04 se cierra con la excepción histórica aceptada por el usuario. "
        "Este informe deja constancia del cierre técnico; la aceptación formal del equipo de QA no consta aquí."
    ))
    story.append(paragraph("Estado vigente por punto", "h1"))
    table(story, ("Punto", "Verificación de cierre"), [
        ("C9-01", "La salida manual, el traspaso y la merma respetan la unidad reservada; no se registró una salida indebida."),
        ("C9-02", "Auditoría en Pruebas muestra el historial permanente de bajas y su enlace es visible para perfiles con permiso."),
        ("C9-03", "Un anticipo ficticio de MXN 1.00 actualizó el pendiente de PI-261123-0001 a MXN 3,680.75 en la lista."),
        ("C9-04", "Vista previa nueva comprobada. Cerrado con excepción: 16 referencias históricas carecen de archivo original."),
        ("C9-05", "La OC y las dos remisiones descargadas muestran las cotizaciones de origen correctas."),
        ("C9-06", "El formulario de cancelación exige motivo y registra la baja justificada en Auditoría."),
        ("C9-07", "El PDF y el Excel de una cotización cancelada muestran la marca de cancelación."),
        ("C9-08", "Plurales, referencias comerciales y condiciones de pago revisados en la versión publicada."),
    ], [55, 449])
    story.append(paragraph("Alcance del cierre", "h1"))
    story.append(paragraph(
        "Las pruebas de anticipo y cancelación se realizaron con datos ficticios en el espacio Pruebas, "
        "aislado de la operación. El 4 de diciembre se aprobaron 399 pruebas automatizadas, sin fallas, "
        "y la compilación pública. Las comprobaciones visuales se describen en las páginas siguientes."
    ))
    story.append(PageBreak())

    story.append(paragraph("C9-01 | Existencia comprometida", "h1"))
    story.append(paragraph(
        "PI-261130-0001 tenía una unidad del producto 2239955 reservada. En Almacén 01 había "
        "1 unidad física y 0 unidades libres. El intento de salida manual fue rechazado; "
        "el pedido conservó la acción para generar su remisión formal."
    ))
    figure(story, "C1-A-pedido-reservado.png", 456, "C1-A. Unidad reservada en el pedido.")
    figure(story, "C1-B-salida-bloqueada.png", 390, "C1-B. Formulario de salida: 1 física, 1 comprometida y 0 libres.")
    figure(story, "C1-C-pedido-remisionable.png", 456, "C1-C. El pedido mantuvo la opción de remisión.")
    story.append(PageBreak())

    story.append(paragraph("C9-02 | Bajas permanentes", "h1"))
    story.append(paragraph(
        "Auditoría mostró la cancelación de COT-261202-0001 con folio, motivo, responsable y fecha. "
        "Después de publicar el ajuste de navegación, el perfil Desarrollo con permiso pudo abrir Auditoría en Pruebas. "
        "La captura siguiente es anterior al último ajuste visual de referencias técnicas; la verificación posterior se registró en la aplicación publicada."
    ))
    figure(story, "C2-A-auditoria-permanente-pruebas.png", 476, "C2-A. Consulta de baja permanente por folio, captura del corte inicial.")
    story.append(paragraph("C9-03 | Anticipo y pendiente", "h1"))
    story.append(paragraph(
        "Las capturas E1 y E2 muestran los pendientes antes de registrar el anticipo. "
        "Posteriormente se aplicó MXN 1.00 a PI-261123-0001: el sistema confirmó MXN 3,680.75 "
        "y el selector reabierto mostró ese mismo saldo. PI-261109-0002 permaneció en MXN 1,548.55."
    ))
    figure(story, "E1-pendiente-261123-0001.png", 440, "E1. Pendiente anterior al anticipo: MXN 3,681.75.")
    figure(story, "E2-pendiente-261109-0002.png", 440, "E2. Otro pedido: MXN 1,548.55, sin cambio por la prueba.")
    story.append(PageBreak())

    story.append(paragraph("C9-04 | Vista previa y excepción histórica", "h1"))
    story.append(paragraph(
        "Se comprobó la vista previa de un archivo nuevo respaldado en Supabase Storage. "
        "Existen 16 referencias históricas sin archivo disponible; el usuario confirmó que no dispone de los originales. "
        "C9-04 queda cerrado con esa excepción explícita. Las referencias se conservan, "
        "pero no se reconstruyen archivos ni se presenta una vista previa inexistente."
    ))
    figure(story, "E3-aviso-archivo-historico.png", 400, "E3. Aviso de archivo histórico no disponible; documenta el límite, no una recuperación.")
    story.append(paragraph("C9-05 | Dos cotizaciones en los documentos", "h1"))
    story.append(paragraph(
        "El pedido PI-261202-0002 procede de COT-261202-0003 (USD) y COT-261202-0002 (MXN). "
        "El PDF descargado de OCP-261202-0001 incluye ambas referencias en su relación y partidas. "
        "También incluye COT-261202-0004 porque la OC agrupa otro pedido. "
        "REM-261202-0002 cita COT-261202-0003 y REM-261202-0003 cita COT-261202-0002."
    ))
    figure(story, "E4-origen-dos-cotizaciones.png", 425, "E4. Las dos cotizaciones de origen en el pedido.")
    figure(story, "E5-origen-por-partida.png", 425, "E5. Cada partida conserva su propia cotización y moneda.")
    story.append(PageBreak())

    story.append(paragraph("C9-05 | PDF descargados cotejados", "h1"))
    table(story, ("Archivo conservado", "Referencia comprobada", "SHA-256"), [
        ("C9-05-OCP-261202-0001-descargada.pdf", "COT-261202-0003 y COT-261202-0002", "2ac66dae7c84…"),
        ("C9-05-REM-261202-0002-descargada.pdf", "COT-261202-0003", "cc3bf57829f4…"),
        ("C9-05-REM-261202-0003-descargada.pdf", "COT-261202-0002", "5e725730b99a…"),
    ], [224, 175, 105])
    story.append(paragraph(
        "Los tres PDF completos están en la carpeta evidencias. El manifiesto adjunto conserva sus SHA-256 íntegros."
    ))
    story.append(paragraph("C9-06 | Cancelación justificada", "h1"))
    story.append(paragraph(
        "En la cotización ficticia COT-261204-0001, el botón de cancelar abrió el formulario propio. "
        "El envío sin motivo mostró un error en el formulario y no canceló. "
        "Tras registrar el motivo de QA, el estado cambió a Cancelada y Auditoría mostró el folio, "
        "la justificación, el responsable y la fecha."
    ))
    story.append(paragraph("C9-07 | Documento cancelado", "h1"))
    story.append(paragraph(
        "La vista previa y el PDF de COT-261204-0001 mostraron COTIZACIÓN CANCELADA y "
        "CANCELADA · SIN VALIDEZ COMERCIAL. El archivo Excel descargado contiene el mismo folio y marca. "
        "La captura E6 es de otra cotización cancelada del corte inicial y confirma la presentación del PDF."
    ))
    figure(story, "E6-cotizacion-cancelada.png", 432, "E6. Encabezado y franja de cancelación en el PDF del corte inicial.")
    story.append(paragraph("C9-08 | Textos y referencias", "h1"))
    story.append(paragraph(
        "En la versión publicada se observaron formas correctas como «1 disponible», «1 ud.», "
        "«1 unidad autorizada» y «1 unidad reservada». Movimientos y Auditoría muestran folios comerciales "
        "de recepción, remisión y cancelación. Auditoría sustituyó el identificador interno de divisas "
        "por «Consulta de fuentes cambiarias» y muestra «Perfiles con permiso de Auditoría». "
        "La plantilla nueva de cotización usa una condición de pago comprensible. "
        "La prueba automatizada cubre también el acomodo de una cotización de dos partidas."
    ))
    story.append(paragraph("Cierre de incidencias previas relacionadas", "h1"))
    story.append(paragraph(
        "C8-04 permanece cerrado con el alcance acordado: las tres cotizaciones ya eliminadas "
        "COT-261123-0004, COT-261128-0003 y COT-261201-0012 no se recuperan ni reconstruyen. "
        "No se inventan eventos históricos ni autorías."
    ))
    story.append(paragraph("Verificación y entrega", "h1"))
    table(story, ("Control", "Resultado"), [
        ("Pruebas", "399 aprobadas, 0 fallidas, 0 omitidas."),
        ("Compilación", "npm run build:public terminó correctamente."),
        ("Publicación", "Correcciones funcionales verificadas en probiolab.vercel.app, espacio Pruebas."),
        ("Aceptación formal de QA", "Pendiente de constancia por el equipo de QA. Este PDF documenta el cierre técnico."),
        ("Integridad", "MANIFIESTO_SHA256.txt identifica capturas, PDF descargados y este informe."),
    ], [129, 375])
    story.append(Spacer(1, 10))
    story.append(paragraph(
        "Conclusión: no quedan correcciones funcionales abiertas del Ciclo 9. "
        "El cierre de C9-04 conserva la excepción histórica aprobada por el usuario; "
        "la aceptación formal del ciclo corresponde al equipo de QA."
    ))

    doc = SimpleDocTemplate(
        str(OUTPUT), pagesize=A4, leftMargin=44, rightMargin=44,
        topMargin=46, bottomMargin=50,
        title="PROBIOLAB - Informe de cierre de correcciones Ciclo 9",
        author="PROBIOLAB - Desarrollo", pageCompression=1,
    )
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    write_manifest()
    print(OUTPUT)
    print(MANIFEST)


if __name__ == "__main__":
    build()
