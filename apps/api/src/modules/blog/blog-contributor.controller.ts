import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtPayload } from '@infaq/types';

import { BlogContributorsService } from './blog-contributors.service';
import {
  ContributorBlogPostQueryDto,
  CreateBlogPostDto,
  CreatePreviewLinkDto,
  UpdateBlogPostDto,
} from './dto/blog-post.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

// Blog editors and campaigners. Authorization is checked per request against the DB in
// BlogContributorsService (editor flag / campaigner / campaign ownership).
@ApiTags('Blog')
@Controller('blog/contributor/posts')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('access-token')
export class BlogContributorController {
  constructor(private readonly contributors: BlogContributorsService) {}

  @Get()
  @ApiOperation({ summary: 'List my blog posts (any status)' })
  list(@CurrentUser() user: JwtPayload, @Query() query: ContributorBlogPostQueryDto) {
    return this.contributors.listMine(user.sub, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one of my blog posts, including reviewNote feedback' })
  get(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.contributors.getMine(user.sub, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Write a draft (campaigners must attach one of their own campaigns via campaignId)',
  })
  @ApiBody({ type: CreateBlogPostDto })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateBlogPostDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.create(user.sub, dto, clientInfo);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Edit my draft' })
  @ApiBody({ type: UpdateBlogPostDto })
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateBlogPostDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.update(user.sub, id, dto, clientInfo);
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit my draft for admin review' })
  submit(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.submit(user.sub, id, clientInfo);
  }

  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pull my post back from review to keep editing' })
  withdraw(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.withdraw(user.sub, id, clientInfo);
  }

  @Post(':id/preview-link')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a shareable preview link for my draft' })
  @ApiBody({ type: CreatePreviewLinkDto, required: false })
  previewLink(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreatePreviewLinkDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.createPreviewLink(user.sub, id, dto.expiresInHours ?? 48, clientInfo);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete my unpublished post' })
  remove(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.remove(user.sub, id, clientInfo);
  }
}
