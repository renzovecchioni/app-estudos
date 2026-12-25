import os
import tempfile

from tests.dbguard import assert_safe_test_database

# Precisa vir antes de importar a aplicacao (settings sao lidas na importacao).
os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://estudos@127.0.0.1:5434/estudos_test"
)
# Antes de importar a aplicacao e de qualquer conexao: as fixtures apagam o schema deste banco.
assert_safe_test_database(os.environ["DATABASE_URL"])
os.environ.setdefault("JWT_SECRET", "segredo-somente-para-testes-0123456789")
# Uploads dos testes nunca vao para o `.storage/` de desenvolvimento.
os.environ["STORAGE_LOCAL_DIR"] = tempfile.mkdtemp(prefix="estudos-test-storage-")
# Nenhum teste chama a IA de verdade, mesmo que o `.env` de quem roda a suite tenha uma chave.
os.environ["AI_PROVIDER"] = "anthropic"
os.environ["ANTHROPIC_API_KEY"] = ""

import pytest  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from estudos import models  # noqa: E402
from estudos.core.db import Base, SessionLocal, engine  # noqa: E402
from estudos.core.ratelimit import reset_all  # noqa: E402
from estudos.main import create_app  # noqa: E402
from estudos.modules.ai.deps import get_llm, get_transcriber  # noqa: E402
from estudos.modules.ai.providers.base import TranscriptResult, TranscriptSegment  # noqa: E402
from estudos.modules.questions.models import Question  # noqa: E402
from estudos.modules.subjects.models import Subject, Topic  # noqa: E402
from tests.ai_fakes import FakeLLM, FakeTranscriber  # noqa: E402

assert models.Base is Base


@pytest.fixture(scope="session", autouse=True)
async def _schema():
    async with engine.begin() as conn:
        # Recria o schema do zero: `users` <-> `files` formam um ciclo de FKs (use_alter) e o
        # `drop_all` falharia contra um banco criado antes dessa FK existir.
        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
        # Busca da rede: o indice GIN `gin_trgm_ops` e a normalizacao precisam delas.
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS unaccent"))
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
async def _clean(_schema):
    async with engine.begin() as conn:
        tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
        await conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    reset_all()


@pytest.fixture
def app():
    return create_app()


@pytest.fixture
async def client(app):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.fixture
def fake_llm(app):
    """Troca o LLM do `client`; o teste escreve as respostas em `fake_llm.script`."""
    fake = FakeLLM([])
    app.dependency_overrides[get_llm] = lambda: fake
    yield fake
    app.dependency_overrides.pop(get_llm, None)


@pytest.fixture
def fake_transcriber(app):
    """Troca o transcritor do `client`; o teste muda o resultado em `fake_transcriber.result`."""
    segment = TranscriptSegment(0, 1000, "Trecho de teste", avg_logprob=-0.1, no_speech_prob=0.0)
    fake = FakeTranscriber(TranscriptResult([segment], duration_ms=1000, language="pt"))
    app.dependency_overrides[get_transcriber] = lambda: fake
    yield fake
    app.dependency_overrides.pop(get_transcriber, None)


async def register(client: AsyncClient, email: str = "ana@example.com") -> dict:
    r = await client.post("/auth/register", json={"email": email, "password": "senha-forte-123"})
    assert r.status_code == 201, r.text
    return r.json()


def auth(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


@pytest.fixture
async def ana(client):
    return await register(client, "ana@example.com")


@pytest.fixture
async def bia(client):
    return await register(client, "bia@example.com")


@pytest.fixture
async def catalog():
    """Disciplina de catalogo com 1 assunto e 3 questoes autorais."""
    async with SessionLocal() as s:
        subject = Subject(name="Probabilidade", owner_id=None)
        s.add(subject)
        await s.flush()
        topic = Topic(subject_id=subject.id, name="Probabilidade condicional")
        other = Topic(subject_id=subject.id, name="Eventos independentes")
        s.add_all([topic, other])
        await s.flush()
        qs = [
            Question(
                topic_id=topic.id,
                statement=f"Questao {i}",
                choices=["A", "B", "C"],
                correct_answer="B",
                short_solution="Resposta curta",
                step_solution="Passo a passo",
                source="teste-autoral",
            )
            for i in range(3)
        ]
        s.add_all(qs)
        await s.commit()
        return {
            "subject_id": str(subject.id),
            "topic_id": str(topic.id),
            "other_topic_id": str(other.id),
            "question_ids": [str(q.id) for q in qs],
        }
