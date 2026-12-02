"""Extract once, then persist page-aware context for upload and email ingest."""
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.agents.summary_agent import SummaryResult, summary_agent
from app.rag.chunker import chunk_with_sources
from app.config import settings
from app.rag.pdf_loader import PDFDocument, load_pdf
from app.services.secret_box import ProjectRedactor, protect_intermediate_inference, scan_text_for_secrets


@dataclass
class ExtractedPDF:
    pdf: PDFDocument
    pages: list[dict]
    chunks: list[dict]


@dataclass
class ProcessedPDF(ExtractedPDF):
    summary: SummaryResult
    source_text: str


def extract_pdf_context(source: bytes, filename: str) -> ExtractedPDF:
    pdf = load_pdf(source=source, filename=filename)
    pages = [
        {"page_number": page.page_number, "text": page.text}
        for page in pdf.pages
    ]
    return ExtractedPDF(pdf=pdf, pages=pages, chunks=chunks_for_source(pdf.full_text))


def chunks_for_source(text: str) -> list[dict]:
    return [{"chunk_index": part.chunk_index, "page_number": part.source_pages[0] if part.source_pages else 1,
             "page_numbers": list(part.source_pages), "text": part.text}
            for part in chunk_with_sources(text, settings.pdf_chunk_tokens, settings.pdf_chunk_overlap_tokens)]


def summarize_redacted(text: str, title: str, redact: ProjectRedactor) -> SummaryResult:
    with protect_intermediate_inference(redact):
        summary = summary_agent.summarize_text(text, redact(title))
    for field in ("executive_summary", "key_points", "commitments", "deadlines", "full_markdown", "thinking_process"):
        setattr(summary, field, redact.data(getattr(summary, field)))
    return summary


def process_pdf_context(source: bytes, filename: str, *, db: Session | None = None,
                        project_id: str | None = None) -> ProcessedPDF:
    extracted = extract_pdf_context(source, filename)
    if not extracted.pdf.full_text.strip():
        raise ValueError(extracted.pdf.warning or "Không trích xuất được văn bản từ PDF.")
    source_text = extracted.pdf.full_text
    if db is not None and project_id:
        scan_text_for_secrets(db, project_id, source_text, source="auto_pdf")
        redact = ProjectRedactor(db, project_id)
        source_text = redact(source_text)
        extracted.pages = redact.data(extracted.pages)
        # Chunk after masking so a chunk boundary cannot expose part of a value.
        extracted.chunks = chunks_for_source(source_text)
        summary = summarize_redacted(source_text, filename, redact)
    else:
        summary = summary_agent.summarize_text(source_text, filename)
    summary.total_pages = extracted.pdf.total_pages
    summary.source_filename = filename
    return ProcessedPDF(
        pdf=extracted.pdf, pages=extracted.pages,
        chunks=extracted.chunks, summary=summary, source_text=source_text,
    )
