from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from pydantic import AfterValidator

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.core.storage import get_storage
from estudos.core.text import no_nul
from estudos.modules.communities import (
    channels,
    invitations,
    library,
    members,
    messages,
    policy,
    reactions,
    service,
)
from estudos.modules.communities.schemas import (
    BanOut,
    ChannelIn,
    ChannelMembershipOut,
    ChannelMembersOut,
    ChannelRef,
    ChannelUpdate,
    CommunityDetail,
    CommunityIn,
    CommunityOut,
    CommunityPage,
    CommunityUpdate,
    InvitationAnswer,
    InvitationIn,
    InvitationOut,
    MemberPage,
    MembershipOut,
    MessageIn,
    MessageOut,
    MessagePage,
    PendingInvitationPage,
    ReactionsOut,
    RequestAnswer,
    RequestOut,
    RoleIn,
    SentInvitationOut,
)
from estudos.modules.materials.schemas import MaterialOut
from estudos.modules.social.router import save_post_limit
from estudos.modules.social.schemas import SaveToSubjectIn

router = APIRouter(prefix="/communities", tags=["communities"])
channels_router = APIRouter(prefix="/channels", tags=["communities"])
messages_router = APIRouter(prefix="/messages", tags=["communities"])
invitations_router = APIRouter(prefix="/invitations", tags=["communities"])

# Os seis codigos de `policy.REACTION_CODES`; qualquer outro e 422 antes de tocar no banco.
ReactionCode = Literal[*policy.REACTION_CODES]

# Uma cota so para entrar, pedir e responder pedidos.
_join_limit = Depends(rate_limit("join", 20, 60))
# Idem para reagir e desfazer.
_reaction_limit = Depends(rate_limit("reaction", 60, 60))


@router.post(
    "",
    response_model=CommunityOut,
    dependencies=[Depends(rate_limit("community", 5, 60))],
)
async def create_community(body: CommunityIn, user: CurrentUser, session: SessionDep):
    community = await service.create_community(session, user, body)
    return await service.build_community_out(session, user, community)


@router.get("", response_model=CommunityPage)
async def list_communities(
    user: CurrentUser,
    session: SessionDep,
    scope: Literal["mine", "discover"] = "mine",
    q: Annotated[str | None, Query(max_length=80), AfterValidator(no_nul)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    """`q` e `cursor` so valem para `discover`; `mine` devolve tudo."""
    if scope == "discover":
        return await service.discover(session, user, q, cursor)
    active = await service.list_mine(session, user)
    pending = await service.list_pending(session, user)
    return CommunityPage(
        items=await service.build_community_outs(session, user, active),
        pending=await service.build_community_outs(session, user, pending),
    )


@router.get("/{community_id}", response_model=CommunityDetail)
async def get_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    return await service.read_community(session, user, community_id)


@router.patch("/{community_id}", response_model=CommunityOut)
async def update_community(
    community_id: UUID, body: CommunityUpdate, user: CurrentUser, session: SessionDep
):
    community = await service.update_community(session, user, community_id, body)
    return await service.build_community_out(session, user, community)


@router.delete("/{community_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    await service.delete_community(session, user, community_id)


# --- membros: toda mudanca de vinculo devolve o estado resultante ----------------------------


@router.post("/{community_id}/join", response_model=MembershipOut, dependencies=[_join_limit])
async def join_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    return members.membership_out(await members.join(session, user, community_id))


@router.delete("/{community_id}/membership", response_model=MembershipOut)
async def leave_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    """Sai, ou cancela o pedido de entrada."""
    await members.leave(session, user, community_id)
    return members.membership_out(None)


@router.get("/{community_id}/members", response_model=MemberPage)
async def list_members(
    community_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    return await members.list_members(session, user, community_id, cursor)


@router.get("/{community_id}/requests", response_model=list[RequestOut])
async def list_requests(community_id: UUID, user: CurrentUser, session: SessionDep):
    return await members.list_requests(session, user, community_id)


@router.put(
    "/{community_id}/requests/{user_id}",
    response_model=MembershipOut,
    dependencies=[_join_limit],
)
async def answer_request(
    community_id: UUID, user_id: UUID, body: RequestAnswer, user: CurrentUser, session: SessionDep
):
    return members.membership_out(
        await members.answer_request(session, user, community_id, user_id, body.accept)
    )


@router.put("/{community_id}/members/{user_id}/role", response_model=MembershipOut)
async def change_role(
    community_id: UUID, user_id: UUID, body: RoleIn, user: CurrentUser, session: SessionDep
):
    return members.membership_out(
        await members.change_role(session, user, community_id, user_id, body.role)
    )


@router.delete("/{community_id}/members/{user_id}", response_model=MembershipOut)
async def remove_member(community_id: UUID, user_id: UUID, user: CurrentUser, session: SessionDep):
    await members.remove_member(session, user, community_id, user_id)
    return members.membership_out(None)


@router.get("/{community_id}/bans", response_model=list[BanOut])
async def list_bans(community_id: UUID, user: CurrentUser, session: SessionDep):
    return await members.list_bans(session, user, community_id)


@router.put("/{community_id}/bans/{user_id}", response_model=MembershipOut)
async def ban_member(community_id: UUID, user_id: UUID, user: CurrentUser, session: SessionDep):
    return members.membership_out(await members.ban(session, user, community_id, user_id))


@router.delete("/{community_id}/bans/{user_id}", response_model=MembershipOut)
async def unban_member(community_id: UUID, user_id: UUID, user: CurrentUser, session: SessionDep):
    await members.unban(session, user, community_id, user_id)
    return members.membership_out(None)


# --- canais ---------------------------------------------------------------------------------


@router.get("/{community_id}/channels", response_model=list[ChannelRef])
async def list_channels(community_id: UUID, user: CurrentUser, session: SessionDep):
    """So os que eu leio."""
    return await channels.list_channels(session, user, community_id)


@router.post("/{community_id}/channels", response_model=ChannelRef)
async def create_channel(
    community_id: UUID, body: ChannelIn, user: CurrentUser, session: SessionDep
):
    return await channels.create_channel(session, user, community_id, body)


@channels_router.patch("/{channel_id}", response_model=ChannelRef)
async def update_channel(
    channel_id: UUID, body: ChannelUpdate, user: CurrentUser, session: SessionDep
):
    return await channels.update_channel(session, user, channel_id, body)


@channels_router.delete("/{channel_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_channel(channel_id: UUID, user: CurrentUser, session: SessionDep):
    await channels.delete_channel(session, user, channel_id)


@channels_router.get("/{channel_id}/members", response_model=ChannelMembersOut)
async def list_channel_members(channel_id: UUID, user: CurrentUser, session: SessionDep):
    return await channels.list_channel_members(session, user, channel_id)


@channels_router.put("/{channel_id}/members/{user_id}", response_model=ChannelMembershipOut)
async def add_channel_member(
    channel_id: UUID, user_id: UUID, user: CurrentUser, session: SessionDep
):
    await channels.add_channel_member(session, user, channel_id, user_id)
    return ChannelMembershipOut(user_id=user_id, in_channel=True)


@channels_router.delete("/{channel_id}/members/{user_id}", response_model=ChannelMembershipOut)
async def remove_channel_member(
    channel_id: UUID, user_id: UUID, user: CurrentUser, session: SessionDep
):
    await channels.remove_channel_member(session, user, channel_id, user_id)
    return ChannelMembershipOut(user_id=user_id, in_channel=False)


# --- mensagens ------------------------------------------------------------------------------


@channels_router.get("/{channel_id}/messages", response_model=MessagePage)
async def list_messages(
    channel_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    return await messages.list_messages(session, user, channel_id, cursor)


@channels_router.post(
    "/{channel_id}/messages",
    response_model=MessageOut,
    dependencies=[Depends(rate_limit("message", 30, 60))],
)
async def send_message(channel_id: UUID, body: MessageIn, user: CurrentUser, session: SessionDep):
    return await messages.send_message(session, get_storage(), user, channel_id, body)


@messages_router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message(message_id: UUID, user: CurrentUser, session: SessionDep):
    await messages.delete_message(session, user, message_id)


@messages_router.put(
    "/{message_id}/reactions/{code}",
    response_model=ReactionsOut,
    dependencies=[_reaction_limit],
)
async def react_to_message(
    message_id: UUID, code: ReactionCode, user: CurrentUser, session: SessionDep
):
    return await reactions.react(session, user, message_id, code)


@messages_router.delete(
    "/{message_id}/reactions/{code}",
    response_model=ReactionsOut,
    dependencies=[_reaction_limit],
)
async def unreact_to_message(
    message_id: UUID, code: ReactionCode, user: CurrentUser, session: SessionDep
):
    return await reactions.unreact(session, user, message_id, code)


@messages_router.post(
    "/{message_id}/save-to-subject",
    response_model=list[MaterialOut],
    dependencies=[save_post_limit],
)
async def save_message_to_subject(
    message_id: UUID, body: SaveToSubjectIn, user: CurrentUser, session: SessionDep
):
    """Copia a mensagem para a biblioteca da materia: um material por anexo, ou uma nota."""
    return await library.save_message_to_subject(
        session, get_storage(), user, message_id, body.subject_id
    )


# --- convites -------------------------------------------------------------------------------


@router.post(
    "/{community_id}/invitations",
    response_model=SentInvitationOut,
    dependencies=[Depends(rate_limit("invite", 20, 60))],
)
async def invite_to_community(
    community_id: UUID, body: InvitationIn, user: CurrentUser, session: SessionDep
):
    invitation = await invitations.invite(session, user, community_id, body.username)
    return SentInvitationOut(
        id=invitation.id,
        community_id=invitation.community_id,
        username=body.username.strip().lower(),
        created_at=invitation.created_at,
    )


@router.get("/{community_id}/invitations", response_model=PendingInvitationPage)
async def list_sent_invitations(
    community_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    """Os pendentes da comunidade, para quem pode convidar."""
    return await invitations.list_sent(session, user, community_id, cursor)


@invitations_router.get("", response_model=list[InvitationOut])
async def list_invitations(user: CurrentUser, session: SessionDep):
    """So os convites pendentes que eu recebi."""
    return await invitations.list_mine(session, user)


@invitations_router.put("/{invitation_id}", response_model=MembershipOut)
async def answer_invitation(
    invitation_id: UUID, body: InvitationAnswer, user: CurrentUser, session: SessionDep
):
    return members.membership_out(
        await invitations.respond(session, user, invitation_id, body.accept)
    )


@invitations_router.delete("/{invitation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invitation(invitation_id: UUID, user: CurrentUser, session: SessionDep):
    await invitations.revoke(session, user, invitation_id)
