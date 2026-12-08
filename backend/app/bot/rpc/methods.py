"""RPC methods."""
import asyncio
import json
import zipfile
from typing import Any, Callable, Dict, List
from uuid import UUID

from pybotx_smartapp_rpc import (
    RPCArgsBaseModel,
    RPCError,
    RPCErrorExc,
    RPCResultResponse,
    SmartApp,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.bot.feature_router import FeatureRouter
from app.schemas.auth import open_id_token
from app.schemas.menu import FeatureMenu
from app.services import ui_elements
from app.services.answers import (
    build_example_file_meta,
    build_file_meta_text,
    build_static_image_url,
    build_user_from_search_text,
)
from app.services.botx_user_search import (
    UserIsBotError,
    UserNotFoundError,
    search_user_on_each_cts,
)
from app.services.download_files import (
    build_missing_file_payload,
    upload_example_file,
    upload_example_files,
)

rpc = FeatureRouter()


async def call_with_delay(
    delay: float, func: Callable[..., Any], *args: Any, **kwargs: Any
) -> None:
    await asyncio.sleep(delay)
    await func(*args, **kwargs)


class EchoArgs(RPCArgsBaseModel):
    text: str  # noqa: WPS110


@rpc.method("menu")
async def menu(smartapp: SmartApp) -> RPCResultResponse[FeatureMenu]:
    rpc_methods = (
        smartapp.bot.state.smartapp_rpc._router.rpc_methods  # noqa: WPS219, WPS437
    )
    features = []
    for _, method in rpc_methods.items():
        if hasattr(method.handler, "feature"):  # noqa: WPS421
            features.append(method.handler.feature)

    return RPCResultResponse(features)


@rpc.feature(
    "echo",
    name="Echo",
    ui_elements=[ui_elements.text_input],
)
async def echo(smartapp: SmartApp, rpc_arguments: EchoArgs) -> RPCResultResponse[str]:
    return RPCResultResponse(rpc_arguments.text)


class UpdateAppCounterArgs(RPCArgsBaseModel):
    count: int
    text: str
    delay: float


@rpc.feature(
    "send_push",
    name="Send push",
    ui_elements=[
        ui_elements.count_input,
        ui_elements.text_input,
        ui_elements.delay_input,
    ],
)
async def send_push(
    smartapp: SmartApp, rpc_arguments: UpdateAppCounterArgs
) -> RPCResultResponse[None]:
    asyncio.create_task(
        call_with_delay(
            rpc_arguments.delay,
            smartapp.send_push,
            rpc_arguments.count,
            rpc_arguments.text,
        )
    )
    return RPCResultResponse(f"Notification will be sent in {rpc_arguments.delay} sec")


class SendPushArgs(RPCArgsBaseModel):
    title: str
    body: str
    meta: Dict[str, Any] = Field(default_factory=dict)
    delay: float

    @field_validator("meta", mode="before")
    @classmethod
    def parse_configuration(cls, value: Any) -> Dict[str, Any]:  # noqa: WPS110
        if isinstance(value, str):
            return json.loads(value)
        return value


@rpc.feature(
    "send_custom_push",
    name="Send custom push",
    ui_elements=[
        ui_elements.title_input,
        ui_elements.body_input,
        ui_elements.meta_input,
        ui_elements.delay_input,
    ],
)
async def send_custom_push(
    smartapp: SmartApp, rpc_arguments: SendPushArgs
) -> RPCResultResponse[str]:
    asyncio.create_task(
        call_with_delay(
            rpc_arguments.delay,
            smartapp.send_custom_push,
            rpc_arguments.title,
            rpc_arguments.body,
            rpc_arguments.meta,
        )
    )
    return RPCResultResponse(f"Push will be sent in {rpc_arguments.delay} sec")


class SendNotificationArgs(RPCArgsBaseModel):
    delay: float


@rpc.feature(
    "send_notification",
    name="Send notification",
    ui_elements=[ui_elements.delay_input],
)
async def send_notification(
    smartapp: SmartApp, rpc_arguments: SendNotificationArgs
) -> RPCResultResponse[str]:
    asyncio.create_task(
        call_with_delay(rpc_arguments.delay, smartapp.send_event, "Notification")
    )
    return RPCResultResponse(f"Notification will be sent in {rpc_arguments.delay} sec")


@rpc.feature("echo_file", name="Echo file", ui_elements=[ui_elements.file_picker])
async def echo_file(smartapp: SmartApp) -> RPCResultResponse[str]:
    try:
        async_file = smartapp.event.files[0]
    except IndexError:
        raise RPCErrorExc(
            RPCError(
                reason="Async files required",
                id="ASYNC_FILES_REQUIRED",
            )
        )

    return RPCResultResponse(build_file_meta_text(async_file), files=[async_file])


@rpc.feature("echo_files", name="Echo files", ui_elements=[ui_elements.files_picker])
async def echo_files(smartapp: SmartApp) -> RPCResultResponse[str]:
    async_files = smartapp.event.files
    if not async_files:
        raise RPCErrorExc(
            RPCError(
                reason="Async files required",
                id="ASYNC_FILES_REQUIRED",
            )
        )

    return RPCResultResponse(
        "\n\n".join([build_file_meta_text(file_meta) for file_meta in async_files]),
        files=async_files,
    )


class SearchUsersArgs(RPCArgsBaseModel):
    huids: list[UUID]


@rpc.feature("search_users", name="Search users", ui_elements=[ui_elements.huids_input])
async def search_users(
    smartapp: SmartApp, rpc_arguments: SearchUsersArgs
) -> RPCResultResponse[str]:
    search_results = []
    for huid in rpc_arguments.huids:
        try:
            user, _ = await search_user_on_each_cts(smartapp.bot, huid)
        except UserIsBotError:
            search_results.append(f"{huid} is bot")
            continue
        except UserNotFoundError:
            search_results.append(f"{huid} not found")
            continue

        search_results.append(build_user_from_search_text(user))

    return RPCResultResponse("\n\n".join(search_results))


@rpc.feature(
    "echo_static_file", name="Echo static file", ui_elements=[ui_elements.file_picker]
)
async def echo_static_file(smartapp: SmartApp) -> RPCResultResponse[str]:
    try:
        async_file = smartapp.event.files[0]
    except IndexError:
        raise RPCErrorExc(
            RPCError(
                reason="Async files required",
                id="ASYNC_FILES_REQUIRED",
            )
        )

    return RPCResultResponse(await build_static_image_url(async_file, smartapp))


class GetExampleFileArgs(RPCArgsBaseModel):
    file_type: str


@rpc.feature(
    "get_example_file", name="Example file", ui_elements=[ui_elements.file_type]
)
async def get_example_file(
    smartapp: SmartApp, rpc_arguments: GetExampleFileArgs
) -> RPCResultResponse[str]:
    try:
        async_file = await build_example_file_meta(rpc_arguments.file_type, smartapp)
    except IndexError:
        raise RPCErrorExc(
            RPCError(
                reason="File type required",
                id="ASYNC_FILES_REQUIRED",
            )
        )

    return RPCResultResponse("ok", files=[async_file])


@rpc.method("keycloak-token")
async def token(smartapp: SmartApp) -> RPCResultResponse[str]:
    return RPCResultResponse(open_id_token.get())


@rpc.method("list_archive_files")
async def list_archive_files(
    smartapp: SmartApp,
) -> RPCResultResponse[List[str]]:
    if not smartapp.event.files:
        raise RPCErrorExc(
            RPCError(
                reason="No files provided",
                id="FILES_REQUIRED",
            )
        )

    async_file = smartapp.event.files[0]
    file_list: List[str] = []

    async with async_file.open() as tmp_file:
        await tmp_file.seek(0)  # noqa: WPS432

        try:
            with zipfile.ZipFile(tmp_file._file) as zf:
                file_list = zf.namelist()
        except zipfile.BadZipFile:
            raise RPCErrorExc(
                RPCError(
                    reason="File is not a valid zip archive",
                    id="INVALID_ARCHIVE",
                )
            )

    return RPCResultResponse(file_list)


class DownloadFileItem(BaseModel):
    """File that can be downloaded by the SmartApp client."""

    model_config = ConfigDict(populate_by_name=True)

    key: str
    name: str
    size: int
    exists: bool
    file_data: Dict[str, Any] = Field(alias="file")


class DownloadFilesResult(BaseModel):
    """Files list for the file download feature."""

    files: List[DownloadFileItem]


@rpc.method("download_files")
async def download_files(
    smartapp: SmartApp,
) -> RPCResultResponse[DownloadFilesResult]:
    payloads = await upload_example_files(smartapp)

    download_files_items = [
        DownloadFileItem(
            key="file-{0}".format(index),
            name=payload["file_name"],
            size=payload["file_size"],
            exists=True,
            file_data=payload,
        )
        for index, payload in enumerate(payloads, start=1)
    ]

    missing_payload = build_missing_file_payload(payloads[0])
    download_files_items.append(
        DownloadFileItem(
            key="missing",
            name=missing_payload["file_name"],
            size=missing_payload["file_size"],
            exists=False,
            file_data=missing_payload,
        )
    )

    return RPCResultResponse(DownloadFilesResult(files=download_files_items))


@rpc.method("download_eicar_file")
async def download_eicar_file(
    smartapp: SmartApp,
) -> RPCResultResponse[DownloadFileItem]:
    payload = await upload_example_file(smartapp, "eicar.com")
    return RPCResultResponse(
        DownloadFileItem(
            key="eicar",
            name=payload["file_name"],
            size=payload["file_size"],
            exists=True,
            file_data=payload,
        )
    )
